import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildScaleGpaReport,
  calculateTargetGpa,
  calculateWeightedGpa,
  type GpaScaleConfig,
  type VerifiedSemesterInput,
} from '../server/modules/gpa/gpaEngine.js';

const UB_SCALE: GpaScaleConfig = {
  id: 'ub-4',
  name: 'UB /4.0',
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
    resultId: 'res-1',
    institution: 'University of Buea',
    academicYear: '2024-2025',
    semester: 'First Semester',
    verifiedAt: '2025-02-01T10:00:00.000Z',
    createdAt: '2025-02-01T09:00:00.000Z',
    printedGpa: null,
    printedGpaText: null,
    printedCreditsEarned: null,
    printedAttemptedCredits: null,
    grades: [],
    ...overrides,
  };
}

describe('Phase 3 GPA engine maths and rules', () => {
  it('computes weighted GPA accurately (34 credits, 54.5 grade points = 1.6)', () => {
    assert.equal(calculateWeightedGpa(34, 54.5), 1.6);
    assert.equal(calculateWeightedGpa(0, 10), null);
    assert.equal(calculateWeightedGpa(12, 48), 4);
  });

  it('produces 1.60 semester GPA on UB /4.0 totaling 34 credits and 54.5 grade points', () => {
    // 10*4(A) + 3*2(C) + 3*1.5(D+) + 4*1(D) + 14*0(F) = 40 + 6 + 4.5 + 4 + 0 = 54.5 pts / 34 cr = 1.6029 -> 1.6
    const sem = makeSemester({
      grades: [
        {
          resultId: 'res-1',
          institution: 'University of Buea',
          academicYear: '2024-2025',
          semester: 'First Semester',
          verifiedAt: '2025-02-01T10:00:00.000Z',
          createdAt: '2025-02-01T09:00:00.000Z',
          courseCode: 'CSC201',
          courseName: 'Algorithms',
          creditValue: 10,
          caMark: 28,
          examMark: 55,
          mark: 83,
          grade: 'A',
        },
        {
          resultId: 'res-1',
          institution: 'University of Buea',
          academicYear: '2024-2025',
          semester: 'First Semester',
          verifiedAt: '2025-02-01T10:00:00.000Z',
          createdAt: '2025-02-01T09:00:01.000Z',
          courseCode: 'MTH201',
          courseName: 'Linear Algebra',
          creditValue: 3,
          caMark: 18,
          examMark: 34,
          mark: 52,
          grade: 'C',
        },
        {
          resultId: 'res-1',
          institution: 'University of Buea',
          academicYear: '2024-2025',
          semester: 'First Semester',
          verifiedAt: '2025-02-01T10:00:00.000Z',
          createdAt: '2025-02-01T09:00:02.000Z',
          courseCode: 'PHY201',
          courseName: 'Mechanics',
          creditValue: 3,
          caMark: 14,
          examMark: 32,
          mark: 46,
          grade: 'D+',
        },
        {
          resultId: 'res-1',
          institution: 'University of Buea',
          academicYear: '2024-2025',
          semester: 'First Semester',
          verifiedAt: '2025-02-01T10:00:00.000Z',
          createdAt: '2025-02-01T09:00:03.000Z',
          courseCode: 'ENG201',
          courseName: 'Technical Writing',
          creditValue: 4,
          caMark: 12,
          examMark: 28,
          mark: 40,
          grade: 'D',
        },
        {
          resultId: 'res-1',
          institution: 'University of Buea',
          academicYear: '2024-2025',
          semester: 'First Semester',
          verifiedAt: '2025-02-01T10:00:00.000Z',
          createdAt: '2025-02-01T09:00:04.000Z',
          courseCode: 'EEE201',
          courseName: 'Circuits',
          creditValue: 14,
          caMark: 10,
          examMark: 15,
          mark: 25,
          grade: 'F',
        },
      ],
    });

    const report = buildScaleGpaReport({
      scale: UB_SCALE,
      semesters: [sem],
      retakePolicy: 'all_attempts',
      weakCourseThreshold: 50,
    });

    assert.equal(report.cumulativeCreditsAttempted, 34);
    assert.equal(report.cumulativeCreditsForGpa, 34);
    assert.equal(report.totalGradePoints, 54.5);
    assert.equal(report.cumulativeGpa, 1.6);
    assert.equal(report.semesters[0].gpa, 1.6);

    // Default UB /4.0: A (10) + C (3) = 13 credits earned; D+, D, F do not earn credit
    assert.equal(report.cumulativeCreditsEarned, 13);
    assert.deepEqual(
      report.resits.map((r) => r.courseCode),
      ['EEE201', 'ENG201', 'PHY201'],
    );
  });

  it('respects configurable D+ earns-credit toggle', () => {
    const dPlusCreditScale: GpaScaleConfig = {
      ...UB_SCALE,
      gradeEarnsCredit: { ...UB_SCALE.gradeEarnsCredit, 'D+': true },
    };

    const sem = makeSemester({
      grades: [
        {
          resultId: 'res-1',
          institution: 'UB',
          academicYear: '2024-2025',
          semester: 'First Semester',
          verifiedAt: '2025-02-01T10:00:00.000Z',
          createdAt: '2025-02-01T09:00:00.000Z',
          courseCode: 'PHY201',
          courseName: 'Mechanics',
          creditValue: 4,
          caMark: 15,
          examMark: 31,
          mark: 46,
          grade: 'D+',
        },
        {
          resultId: 'res-1',
          institution: 'UB',
          academicYear: '2024-2025',
          semester: 'First Semester',
          verifiedAt: '2025-02-01T10:00:00.000Z',
          createdAt: '2025-02-01T09:00:01.000Z',
          courseCode: 'ENG201',
          courseName: 'Writing',
          creditValue: 4,
          caMark: 10,
          examMark: 30,
          mark: 40,
          grade: 'D',
        },
      ],
    });

    const withoutDPlus = buildScaleGpaReport({
      scale: UB_SCALE,
      semesters: [sem],
      retakePolicy: 'all_attempts',
      weakCourseThreshold: 50,
    });
    assert.equal(withoutDPlus.cumulativeCreditsEarned, 0);
    assert.equal(withoutDPlus.resits.length, 2);

    const withDPlus = buildScaleGpaReport({
      scale: dPlusCreditScale,
      semesters: [sem],
      retakePolicy: 'all_attempts',
      weakCourseThreshold: 50,
    });
    assert.equal(withDPlus.cumulativeCreditsEarned, 4);
    assert.deepEqual(
      withDPlus.resits.map((r) => r.courseCode),
      ['ENG201'],
    );
  });

  it('applies retake policy all_attempts vs latest_attempt and auto-passes retaken resits', () => {
    const sem1 = makeSemester({
      resultId: 'sem-1',
      academicYear: '2024-2025',
      semester: 'First Semester',
      grades: [
        {
          resultId: 'sem-1',
          institution: 'UB',
          academicYear: '2024-2025',
          semester: 'First Semester',
          verifiedAt: '2025-02-01T10:00:00.000Z',
          createdAt: '2025-02-01T09:00:00.000Z',
          courseCode: 'MTH101',
          courseName: 'Calculus I',
          creditValue: 4,
          caMark: 10,
          examMark: 12,
          mark: 22,
          grade: 'F',
        },
      ],
    });

    const sem2 = makeSemester({
      resultId: 'sem-2',
      academicYear: '2024-2025',
      semester: 'Second Semester',
      grades: [
        {
          resultId: 'sem-2',
          institution: 'UB',
          academicYear: '2024-2025',
          semester: 'Second Semester',
          verifiedAt: '2025-07-01T10:00:00.000Z',
          createdAt: '2025-07-01T09:00:00.000Z',
          courseCode: 'MTH101',
          courseName: 'Calculus I',
          creditValue: 4,
          caMark: 24,
          examMark: 48,
          mark: 72,
          grade: 'B',
        },
      ],
    });

    const allAttempts = buildScaleGpaReport({
      scale: UB_SCALE,
      semesters: [sem2, sem1], // out of order input should still sort chronologically
      retakePolicy: 'all_attempts',
      weakCourseThreshold: 50,
    });
    // (0 + 12) / (4 + 4) = 1.50
    assert.equal(allAttempts.cumulativeCreditsAttempted, 8);
    assert.equal(allAttempts.totalGradePoints, 12);
    assert.equal(allAttempts.cumulativeGpa, 1.5);
    assert.equal(allAttempts.resits[0].autoPassed, true);
    assert.equal(allAttempts.resits[0].effectiveStatus, 'passed');
    assert.equal(allAttempts.resits[0].attemptCount, 2);

    const latestAttempt = buildScaleGpaReport({
      scale: UB_SCALE,
      semesters: [sem2, sem1],
      retakePolicy: 'latest_attempt',
      weakCourseThreshold: 50,
    });
    // Only latest attempt: 12 / 4 = 3.00
    assert.equal(latestAttempt.cumulativeCreditsAttempted, 4);
    assert.equal(latestAttempt.totalGradePoints, 12);
    assert.equal(latestAttempt.cumulativeGpa, 3);
  });

  it('flags printed vs calculated GPA and credits earned discrepancies', () => {
    const sem = makeSemester({
      printedGpa: 2.5,
      printedGpaText: '2.50',
      printedCreditsEarned: 6,
      grades: [
        {
          resultId: 'res-1',
          institution: 'UB',
          academicYear: '2024-2025',
          semester: 'First Semester',
          verifiedAt: '2025-02-01T10:00:00.000Z',
          createdAt: '2025-02-01T09:00:00.000Z',
          courseCode: 'CSC101',
          courseName: 'Intro to CS',
          creditValue: 3,
          caMark: 20,
          examMark: 40,
          mark: 60,
          grade: 'B',
        },
      ],
    });

    const report = buildScaleGpaReport({
      scale: UB_SCALE,
      semesters: [sem],
      retakePolicy: 'all_attempts',
      weakCourseThreshold: 50,
    });

    assert.equal(report.warnings.length, 2);
    assert.equal(report.warnings[0].code, 'GPA_MISMATCH');
    assert.equal(report.warnings[1].code, 'CREDITS_EARNED_MISMATCH');
  });

  it('detects weak courses with CA vs exam split on numeric scales', () => {
    const scale100: GpaScaleConfig = {
      id: 'num-100',
      name: 'Scale /100',
      scaleType: 'numeric',
      maxScore: 100,
      letterGrades: [],
      gradePoints: {},
      gradeEarnsCredit: {},
    };
    const sem = makeSemester({
      grades: [
        {
          resultId: 'res-1',
          institution: 'Poly',
          academicYear: '2024-2025',
          semester: 'First Semester',
          verifiedAt: '2025-02-01T10:00:00.000Z',
          createdAt: '2025-02-01T09:00:00.000Z',
          courseCode: 'STA101',
          courseName: 'Statistics',
          creditValue: 3,
          caMark: 22,
          examMark: 30,
          mark: 52,
          grade: '52/100',
        },
        {
          resultId: 'res-1',
          institution: 'Poly',
          academicYear: '2024-2025',
          semester: 'First Semester',
          verifiedAt: '2025-02-01T10:00:00.000Z',
          createdAt: '2025-02-01T09:00:01.000Z',
          courseCode: 'STA102',
          courseName: 'Probability',
          creditValue: 3,
          caMark: 24,
          examMark: 56,
          mark: 80,
          grade: '80/100',
        },
      ],
    });

    const report = buildScaleGpaReport({
      scale: scale100,
      semesters: [sem],
      retakePolicy: 'all_attempts',
      weakCourseThreshold: 60,
    });

    assert.equal(report.weakCourses.length, 1);
    assert.equal(report.weakCourses[0].courseCode, 'STA101');
    assert.equal(report.weakCourses[0].caMark, 22);
    assert.equal(report.weakCourses[0].examMark, 30);
  });

  it('keeps manual resit statuses (pending/registered) for unresolved courses', () => {
    const sem = makeSemester({
      grades: [
        {
          resultId: 'res-1',
          institution: 'UB',
          academicYear: '2024-2025',
          semester: 'First Semester',
          verifiedAt: '2025-02-01T10:00:00.000Z',
          createdAt: '2025-02-01T09:00:00.000Z',
          courseCode: 'MAT202',
          courseName: 'ODEs',
          creditValue: 3,
          caMark: 8,
          examMark: 14,
          mark: 22,
          grade: 'F',
        },
      ],
    });

    const report = buildScaleGpaReport({
      scale: UB_SCALE,
      semesters: [sem],
      retakePolicy: 'all_attempts',
      weakCourseThreshold: 50,
      savedResitStatuses: {
        MAT202: { status: 'registered', note: 'June session', updatedAt: '2025-04-01T10:00:00.000Z' },
      },
    });

    assert.equal(report.resits.length, 1);
    assert.equal(report.resits[0].effectiveStatus, 'registered');
    assert.equal(report.resits[0].autoPassed, false);
    assert.equal(report.resits[0].note, 'June session');
  });

  it('calculates target GPA for possible, impossible, and already-achieved cases', () => {
    // Possible: 34 credits, 54.5 pts (1.60 GPA), target 2.20, next 30 credits
    // Needed pts = 2.20 * 64 - 54.5 = 140.8 - 54.5 = 86.3 -> 86.3 / 30 = 2.88
    const possible = calculateTargetGpa({
      currentCredits: 34,
      currentGradePoints: 54.5,
      targetGpa: 2.2,
      nextSemesterCredits: 30,
      maxGpa: 4,
    });
    assert.equal(possible.possible, true);
    assert.equal(possible.alreadyAchieved, false);
    assert.equal(possible.neededGpa, 2.88);

    // Impossible (requires > maxGpa)
    const impossible = calculateTargetGpa({
      currentCredits: 34,
      currentGradePoints: 54.5,
      targetGpa: 3.0,
      nextSemesterCredits: 15,
      maxGpa: 4,
    });
    assert.equal(impossible.possible, false);
    assert.match(impossible.message, /Impossible/i);

    // Impossible (target > scale max)
    const overScale = calculateTargetGpa({
      currentCredits: 34,
      currentGradePoints: 54.5,
      targetGpa: 4.5,
      nextSemesterCredits: 15,
      maxGpa: 4,
    });
    assert.equal(overScale.possible, false);

    // Already secured
    const secured = calculateTargetGpa({
      currentCredits: 30,
      currentGradePoints: 114,
      targetGpa: 2.0,
      nextSemesterCredits: 15,
      maxGpa: 4,
    });
    assert.equal(secured.possible, true);
    assert.equal(secured.alreadyAchieved, true);
    assert.equal(secured.neededGpa, 0);
  });

  it('ignores unsupported manual passed status and tracks resit/carry-over attempts and GPA change', () => {
    const sem1 = makeSemester({
      resultId: 'sem-1',
      academicYear: '2024/2025',
      semester: 'First Semester',
      grades: [
        {
          resultId: 'sem-1',
          institution: 'UB',
          academicYear: '2024/2025',
          semester: 'First Semester',
          verifiedAt: '2025-02-01T10:00:00.000Z',
          createdAt: '2025-02-01T09:00:00.000Z',
          courseCode: 'CSC205',
          courseName: 'Operating Systems',
          creditValue: 4,
          caMark: 10,
          examMark: 14,
          mark: 24,
          grade: 'F',
        },
        {
          resultId: 'sem-1',
          institution: 'UB',
          academicYear: '2024/2025',
          semester: 'First Semester',
          verifiedAt: '2025-02-01T10:00:00.000Z',
          createdAt: '2025-02-01T09:05:00.000Z',
          courseCode: 'ENG101',
          courseName: 'English',
          creditValue: 4,
          caMark: 24,
          examMark: 52,
          mark: 76,
          grade: 'B',
        },
      ],
    });

    // Legacy stale manual 'passed' without verified passing retake must stay 'pending'
    const unresolved = buildScaleGpaReport({
      scale: UB_SCALE,
      semesters: [sem1],
      retakePolicy: 'all_attempts',
      weakCourseThreshold: 50,
      savedResitStatuses: {
        CSC205: { status: 'passed' as unknown as 'pending', kind: 'carry_over', note: 'Legacy claim', updatedAt: null },
      },
    });
    assert.equal(unresolved.resits[0].autoPassed, false);
    assert.equal(unresolved.resits[0].effectiveStatus, 'pending');
    assert.equal(unresolved.resits[0].savedStatus, null);
    assert.equal(unresolved.resits[0].kind, 'carry_over');
    assert.equal(unresolved.resits[0].attempts.length, 1);

    // After verified passing retake in Second Semester, GPA delta & attempts populate cleanly
    const sem2 = makeSemester({
      resultId: 'sem-2',
      academicYear: '2024/2025',
      semester: 'Second Semester',
      grades: [
        {
          resultId: 'sem-2',
          institution: 'UB',
          academicYear: '2024/2025',
          semester: 'Second Semester',
          verifiedAt: '2025-07-01T10:00:00.000Z',
          createdAt: '2025-07-01T09:00:00.000Z',
          courseCode: 'CSC205',
          courseName: 'Operating Systems',
          creditValue: 4,
          caMark: 24,
          examMark: 54,
          mark: 78,
          grade: 'A',
        },
      ],
    });

    const resolvedAll = buildScaleGpaReport({
      scale: UB_SCALE,
      semesters: [sem1, sem2],
      retakePolicy: 'all_attempts',
      weakCourseThreshold: 50,
      savedResitStatuses: {
        CSC205: { status: 'registered', kind: 'carry_over', note: 'Carry-over sem 2', updatedAt: null },
      },
    });
    const itemAll = resolvedAll.resits[0];
    assert.equal(itemAll.autoPassed, true);
    assert.equal(itemAll.effectiveStatus, 'passed');
    assert.equal(itemAll.attempts.length, 2);
    // Sem1 cumulative GPA: (0 + 12) / 8 = 1.50; Sem2 cumulative GPA all_attempts: (0 + 12 + 16) / 12 = 2.33
    assert.equal(itemAll.cumulativeGpaBeforePass, 1.5);
    assert.equal(itemAll.cumulativeGpaAfterLatest, 2.33);
    assert.equal(itemAll.gpaDelta, 0.83);

    const resolvedLatest = buildScaleGpaReport({
      scale: UB_SCALE,
      semesters: [sem1, sem2],
      retakePolicy: 'latest_attempt',
      weakCourseThreshold: 50,
    });
    const itemLatest = resolvedLatest.resits[0];
    // Sem1 cumulative GPA before pass: 1.50; Sem2 latest_attempt drops old F: (12 + 16) / 8 = 3.50 (+2.00)
    assert.equal(itemLatest.cumulativeGpaBeforePass, 1.5);
    assert.equal(itemLatest.cumulativeGpaAfterLatest, 3.5);
    assert.equal(itemLatest.gpaDelta, 2);
  });

  it('counts repeated course codes on the same official slip in both credits and GPA (35 attempted, 29 earned, 87.5 points = 2.50)', () => {
    // Breakdown (FAKE data):
    // - ENG101 (4 cr, A = 4.0)  -> 16.0 pts, 4 earned
    // - MTH101 (4 cr, B+ = 3.5) -> 14.0 pts, 4 earned
    // - CSC101 (3 cr, B+ = 3.5) -> 10.5 pts, 3 earned
    // - PHY101 (6 cr, B = 3.0)  -> 18.0 pts, 6 earned
    // - CHM101 (6 cr, C+ = 2.5) -> 15.0 pts, 6 earned
    // - BIO101 (4 cr, C = 2.0)  ->  8.0 pts, 4 earned
    // - LAB102 (2 cr, B = 3.0)  ->  6.0 pts, 2 earned  (printed row 1)
    // - LAB102 (2 cr, F = 0.0)  ->  0.0 pts, 0 earned  (printed row 2, exam 0)
    // - STA101 (4 cr, F = 0.0)  ->  0.0 pts, 0 earned
    // Totals: attempted = 35, earned = 29, points = 87.5, GPA = 87.5 / 35 = 2.50
    const mk = (
      courseCode: string,
      creditValue: number,
      grade: string,
      examMark: number,
      idx: number,
    ) => ({
      resultId: 'slip-dup-1',
      institution: 'Example University',
      academicYear: '2025/2026',
      semester: 'First Semester',
      verifiedAt: '2026-02-10T10:00:00.000Z',
      createdAt: `2026-02-10T09:00:0${idx}.000Z`,
      courseCode,
      courseName: `Fake ${courseCode}`,
      creditValue,
      caMark: 20,
      examMark,
      mark: 20 + examMark,
      grade,
    });

    const sem = makeSemester({
      resultId: 'slip-dup-1',
      academicYear: '2025/2026',
      semester: 'First Semester',
      printedAttemptedCredits: 35,
      printedCreditsEarned: 29,
      printedGpa: 2.5,
      printedGpaText: '2.50',
      grades: [
        mk('ENG101', 4, 'A', 60, 0),
        mk('MTH101', 4, 'B+', 55, 1),
        mk('CSC101', 3, 'B+', 52, 2),
        mk('PHY101', 6, 'B', 45, 3),
        mk('CHM101', 6, 'C+', 38, 4),
        mk('BIO101', 4, 'C', 32, 5),
        mk('LAB102', 2, 'B', 44, 6),
        mk('LAB102', 2, 'F', 0, 7),
        mk('STA101', 4, 'F', 10, 8),
      ],
    });

    for (const policy of ['all_attempts', 'latest_attempt'] as const) {
      const report = buildScaleGpaReport({
        scale: UB_SCALE,
        semesters: [sem],
        retakePolicy: policy,
        weakCourseThreshold: 50,
      });

      assert.equal(report.semesters[0].creditsAttempted, 35, `semester attempted (${policy})`);
      assert.equal(report.semesters[0].creditsEarned, 29, `semester earned (${policy})`);
      assert.equal(report.semesters[0].totalGradePoints, 87.5, `semester points (${policy})`);
      assert.equal(report.semesters[0].gpa, 2.5, `semester gpa (${policy})`);

      assert.equal(report.cumulativeCreditsAttempted, 35, `cumulative attempted (${policy})`);
      assert.equal(report.cumulativeCreditsEarned, 29, `cumulative earned (${policy})`);
      assert.equal(report.totalGradePoints, 87.5, `cumulative points (${policy})`);
      assert.equal(report.cumulativeGpa, 2.5, `cumulative gpa (${policy})`);
      assert.equal(report.warnings.length, 0, `expected zero printed/calc mismatch (${policy})`);
    }
  });
});
