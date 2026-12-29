import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildScaleGpaReport,
  isUngradedPlaceholder,
  type GpaScaleConfig,
  type VerifiedSemesterInput,
} from '../server/modules/gpa/gpaEngine.js';
import {
  courseCodeMatchKey,
  detectPossibleMissingRows,
  isResultAwaitingResults,
  planExtractedGradeUpserts,
  planResultCaToEnrolledUpdates,
  resolveCaMaxMarkForSync,
} from '../server/modules/results/duplicateCourses.js';
import { computeGradeFlags } from '../server/modules/results/flags.js';

const UB_SCALE: GpaScaleConfig = {
  id: 'scale-ub',
  name: 'UB /4.0',
  scaleType: 'numeric',
  maxScore: 100,
  letterGrades: ['A', 'B+', 'B', 'C+', 'C', 'D+', 'D', 'F'],
  gradePoints: {
    A: 4.0,
    'B+': 3.5,
    B: 3.0,
    'C+': 2.5,
    C: 2.0,
    'D+': 1.5,
    D: 1.0,
    F: 0.0,
  },
  gradeEarnsCredit: {
    A: true,
    'B+': true,
    B: true,
    'C+': true,
    C: true,
    'D+': true,
    D: false,
    F: false,
  },
};

describe('Academics -> Results Sync & PDF Merge/Overwrite', () => {
  it('identifies ungraded synced placeholder rows cleanly', () => {
    assert.equal(isUngradedPlaceholder({ grade: '', examMark: null, mark: null }), true);
    assert.equal(isUngradedPlaceholder({ grade: '   ', examMark: null, mark: null }), true);
    assert.equal(isUngradedPlaceholder({ grade: 'A', examMark: null, mark: null }), false);
    assert.equal(isUngradedPlaceholder({ grade: '', examMark: 45, mark: null }), false);
    assert.equal(isUngradedPlaceholder({ grade: '', examMark: null, mark: 72 }), false);
  });

  it('skips empty-exam synced courses in GPA report with zero fake credits, warnings, or weak courses', () => {
    const semesters: VerifiedSemesterInput[] = [
      {
        resultId: 'res-synced',
        institution: 'UB',
        academicYear: '2025/2026',
        semester: 'First Semester',
        verifiedAt: '2026-01-20T10:00:00.000Z',
        createdAt: '2026-01-10T10:00:00.000Z',
        printedGpa: null,
        printedGpaText: null,
        printedCreditsEarned: null,
        printedAttemptedCredits: null,
        grades: [
          {
            resultId: 'res-synced',
            institution: 'UB',
            academicYear: '2025/2026',
            semester: 'First Semester',
            verifiedAt: '2026-01-20T10:00:00.000Z',
            createdAt: '2026-01-10T10:00:00.000Z',
            courseCode: 'CSC201',
            courseName: 'Algorithms',
            creditValue: 4,
            caMark: 24,
            examMark: null,
            mark: null,
            grade: '',
          },
          {
            resultId: 'res-synced',
            institution: 'UB',
            academicYear: '2025/2026',
            semester: 'First Semester',
            verifiedAt: '2026-01-20T10:00:00.000Z',
            createdAt: '2026-01-10T10:01:00.000Z',
            courseCode: 'MTH201',
            courseName: 'Linear Algebra',
            creditValue: 4,
            caMark: null,
            examMark: null,
            mark: null,
            grade: '',
          },
        ],
      },
    ];

    const report = buildScaleGpaReport({
      scale: UB_SCALE,
      semesters,
      retakePolicy: 'latest',
      weakCourseThreshold: 55,
    });

    assert.equal(report.semesters.length, 1);
    assert.equal(report.semesters[0].gpa, null);
    assert.equal(report.semesters[0].creditsAttempted, 0);
    assert.equal(report.semesters[0].creditsEarned, 0);
    assert.equal(report.semesters[0].courses.length, 0);
    assert.equal(report.unmappedCourses.length, 0);
    assert.equal(report.weakCourses.length, 0);
    assert.equal(report.resits.length, 0);
  });

  it('emits a single clean pending flag for ungraded synced courses', () => {
    const flags = computeGradeFlags(
      {
        courseCode: 'CSC201',
        courseName: 'Algorithms',
        creditValue: 4,
        caMark: 21,
        examMark: null,
        finalMark: null,
        grade: '',
      },
      { expectCaExam: true, expectMark: true },
    );
    assert.equal(flags.length, 1);
    assert.equal(flags[0].code, 'MISSING_FIELDS');
    assert.equal(flags[0].message, 'Exam mark and final grade pending.');
  });

  it('merges/overwrites extracted PDF marks onto existing courses by punctuation-insensitive code and rejects intra-batch duplicates', () => {
    assert.equal(courseCodeMatchKey('csc 201'), 'CSC201');
    assert.equal(courseCodeMatchKey('CSC-201'), 'CSC201');

    const existing = [
      {
        id: 'row-1',
        courseCode: 'CSC201',
        courseName: 'Algorithms',
        creditValue: 4,
        caMark: 22,
        examMark: null,
        mark: null,
        grade: '',
      },
      {
        id: 'row-2',
        courseCode: 'MTH201',
        courseName: 'Linear Algebra',
        creditValue: 4,
        caMark: 19,
        examMark: null,
        mark: null,
        grade: '',
      },
    ];

    const plan = planExtractedGradeUpserts(existing, [
      {
        courseCode: 'CSC 201',
        courseName: 'Data Structures & Algorithms',
        creditValue: 4,
        caMark: 25,
        examMark: 52,
        mark: 77,
        grade: 'B+',
      },
      {
        courseCode: 'MTH-201',
        courseName: 'Linear Algebra',
        creditValue: 4,
        caMark: null, // omitted in PDF -> preserve existing CA 19
        examMark: 48,
        mark: 67,
        grade: 'B',
      },
      {
        courseCode: 'ENG202',
        courseName: 'Technical Writing',
        creditValue: 2,
        caMark: 20,
        examMark: 50,
        mark: 70,
        grade: 'A',
      },
    ]);

    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    assert.equal(plan.ops.length, 3);

    assert.equal(plan.ops[0].kind, 'update');
    if (plan.ops[0].kind === 'update') {
      assert.equal(plan.ops[0].existingId, 'row-1');
      assert.equal(plan.ops[0].values.caMark, 25);
      assert.equal(plan.ops[0].values.examMark, 52);
      assert.equal(plan.ops[0].values.mark, 77);
      assert.equal(plan.ops[0].values.grade, 'B+');
    }

    assert.equal(plan.ops[1].kind, 'update');
    if (plan.ops[1].kind === 'update') {
      assert.equal(plan.ops[1].existingId, 'row-2');
      assert.equal(plan.ops[1].values.caMark, 19); // preserved
      assert.equal(plan.ops[1].values.examMark, 48);
      assert.equal(plan.ops[1].values.grade, 'B');
    }

    assert.equal(plan.ops[2].kind, 'insert');
    if (plan.ops[2].kind === 'insert') {
      assert.equal(plan.ops[2].values.courseCode, 'ENG202');
    }

    // Intra-batch duplicate requires explicit confirmation (never silently drops or merges)
    const dupUnconfirmed = planExtractedGradeUpserts(existing, [
      { courseCode: 'CSC 201', courseName: 'Algorithms', creditValue: 4, caMark: 20, examMark: 40, mark: 60, grade: 'B' },
      { courseCode: 'CSC201', courseName: 'Algorithms', creditValue: 4, caMark: 21, examMark: 0, mark: 21, grade: 'F' },
    ]);
    assert.equal(dupUnconfirmed.ok, false);
    if (!dupUnconfirmed.ok) {
      assert.equal(dupUnconfirmed.code, 'DUPLICATE_CONFIRMATION_REQUIRED');
      assert.match(dupUnconfirmed.error, /listed twice on your slip/i);
      assert.match(dupUnconfirmed.error, /rows 1, 2/i);
    }

    // Once confirmed, 1st row updates existing row-1 and 2nd row is INSERTED as a separate printed row (never merged)
    const dupConfirmed = planExtractedGradeUpserts(
      existing,
      [
        { courseCode: 'CSC 201', courseName: 'Algorithms', creditValue: 4, caMark: 20, examMark: 40, mark: 60, grade: 'B' },
        { courseCode: 'CSC201', courseName: 'Algorithms', creditValue: 4, caMark: 21, examMark: 0, mark: 21, grade: 'F' },
      ],
      { confirmDuplicates: true },
    );
    assert.equal(dupConfirmed.ok, true);
    if (dupConfirmed.ok) {
      assert.equal(dupConfirmed.ops.length, 2);
      assert.equal(dupConfirmed.duplicateGroups.length, 1);
      assert.equal(dupConfirmed.ops[0].kind, 'update');
      if (dupConfirmed.ops[0].kind === 'update') {
        assert.equal(dupConfirmed.ops[0].existingId, 'row-1');
        assert.equal(dupConfirmed.ops[0].values.grade, 'B');
      }
      assert.equal(dupConfirmed.ops[1].kind, 'insert');
      if (dupConfirmed.ops[1].kind === 'insert') {
        assert.equal(dupConfirmed.ops[1].values.courseCode, 'CSC201');
        assert.equal(dupConfirmed.ops[1].values.grade, 'F');
      }
    }

    // Lost-row detection flags results where a repeated code or attempted credits went missing
    const missing = detectPossibleMissingRows({
      extractedRows: [
        { courseCode: 'CSC201' },
        { courseCode: 'CSC201' },
        { courseCode: 'MTH201' },
      ],
      savedCourseCodes: ['CSC201', 'MTH201'],
      printedAttemptedCredits: 35,
      savedAttemptedCredits: 33,
    });
    assert.ok(missing?.detected);
    assert.deepEqual(missing?.missingDuplicateCodes, ['CSC201']);
    assert.match(missing?.reason ?? '', /CSC201/);
    assert.match(missing?.reason ?? '', /35/);

    // No warning when every printed row and credit matches
    const complete = detectPossibleMissingRows({
      extractedRows: [
        { courseCode: 'CSC201' },
        { courseCode: 'CSC201' },
        { courseCode: 'MTH201' },
      ],
      savedCourseCodes: ['CSC201', 'CSC201', 'MTH201'],
      printedAttemptedCredits: 35,
      savedAttemptedCredits: 35,
    });
    assert.equal(complete, null);
  });

  it('plans inverse CA sync from Results back to Academics with safe max-mark bumping and backfill vs overwrite rules', () => {
    assert.equal(resolveCaMaxMarkForSync(30, 22), 30);
    assert.equal(resolveCaMaxMarkForSync(30, 35), 40);
    assert.equal(resolveCaMaxMarkForSync(40, 52), 100);

    const enrolled = [
      { id: 'ec-1', courseCode: 'CEE108', caMark: null, caMaxMark: 30 },
      { id: 'ec-2', courseCode: 'CEF254', caMark: 18, caMaxMark: 30 },
      { id: 'ec-3', courseCode: 'EEF262', caMark: 20, caMaxMark: 30 },
    ];

    const resultRows = [
      { courseCode: 'CEE 108', caMark: 24 }, // fills empty
      { courseCode: 'CEF-254', caMark: 34 }, // differs & exceeds 30 -> bumps max to 40
      { courseCode: 'EEF262', caMark: 20 },  // unchanged -> skip
      { courseCode: 'MEC100', caMark: null }, // null -> skip
    ];

    // Backfill mode (forceOverwrite=false): fills only null enrolled CA marks
    const backfill = planResultCaToEnrolledUpdates(enrolled, resultRows, { forceOverwrite: false });
    assert.deepEqual(backfill, [
      { enrolledCourseId: 'ec-1', previousCaMark: null, newCaMark: 24, newCaMaxMark: 30 },
    ]);

    // Overwrite mode (forceOverwrite=true on PDF import / grade edit): fills empty and updates changed marks
    const overwrite = planResultCaToEnrolledUpdates(enrolled, resultRows, { forceOverwrite: true });
    assert.deepEqual(overwrite, [
      { enrolledCourseId: 'ec-1', previousCaMark: null, newCaMark: 24, newCaMaxMark: 30 },
      { enrolledCourseId: 'ec-2', previousCaMark: 18, newCaMark: 34, newCaMaxMark: 40 },
    ]);
  });

  it('detects empty unverified synced shells as awaitingResults until a PDF or exam/final/grade exists', () => {
    assert.equal(
      isResultAwaitingResults({
        deletedAt: null,
        status: 'unverified',
        hasDocument: false,
        hasRecordedMarks: false,
        printedGpa: null,
      }),
      true,
    );
    assert.equal(
      isResultAwaitingResults({
        deletedAt: '2026-01-15T10:00:00.000Z',
        status: 'unverified',
        hasDocument: false,
        hasRecordedMarks: false,
        printedGpa: null,
      }),
      false,
    );
    assert.equal(
      isResultAwaitingResults({
        deletedAt: null,
        status: 'unverified',
        hasDocument: true,
        hasRecordedMarks: false,
        printedGpa: null,
      }),
      false,
    );
    assert.equal(
      isResultAwaitingResults({
        deletedAt: null,
        status: 'unverified',
        hasDocument: false,
        hasRecordedMarks: true,
        printedGpa: null,
      }),
      false,
    );
    assert.equal(
      isResultAwaitingResults({
        deletedAt: null,
        status: 'verified',
        hasDocument: false,
        hasRecordedMarks: false,
        printedGpa: null,
      }),
      false,
    );
  });
});
