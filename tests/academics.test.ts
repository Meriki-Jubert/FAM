import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildCrossSemesterAttemptHistory,
  computeLocalCourseRiskLevel,
  courseCodeMatchKey,
  matchResultRowsToEnrolledCourses,
  normalizeCourseCode,
  normalizeSemesterName,
  resolveEffectiveHolidayState,
} from '../server/modules/academics/academicsEngine.js';
import { parseRegistrationTextLocally } from '../server/modules/academics/registrationPdfExtractor.js';
import {
  serializeAcademicContextForPrompt,
  type UnifiedAcademicContext,
} from '../server/modules/academics/academicContext.service.js';
import {
  parseAcademicOutlookJson,
  parseHolidayPrepJson,
  parseParentBriefJson,
  parseRegistrationPdfJson,
} from '../server/modules/ai/academicsSchemas.js';

describe('Phase 12 Academics Engine', () => {
  it('normalizes course codes and semester labels safely', () => {
    assert.equal(normalizeCourseCode(' csc  201 '), 'CSC 201');
    assert.equal(courseCodeMatchKey('csc-201'), 'CSC201');
    assert.equal(normalizeSemesterName('1st Semester'), 'First Semester');
    assert.equal(normalizeSemesterName('Sem 2'), 'Second Semester');
    assert.equal(normalizeSemesterName('Unknown term'), null);
  });

  it('auto-activates Holiday Mode strictly past semester end date in Africa/Douala', () => {
    const onEndDate = resolveEffectiveHolidayState({
      todayDate: '2026-07-15',
      semester: 'First Semester',
      termEndDate: '2026-07-15',
      holidayModeOverride: 'auto',
      holidayKindOverride: null,
    });
    assert.equal(onEndDate.isHoliday, false);

    const dayAfterSem1 = resolveEffectiveHolidayState({
      todayDate: '2026-07-16',
      semester: 'First Semester',
      termEndDate: '2026-07-15',
      holidayModeOverride: 'auto',
      holidayKindOverride: null,
    });
    assert.equal(dayAfterSem1.isHoliday, true);
    assert.equal(dayAfterSem1.reason, 'auto_date');
    assert.equal(dayAfterSem1.holidayKind, 'sem1_to_sem2');

    const dayAfterSem2 = resolveEffectiveHolidayState({
      todayDate: '2026-07-16',
      semester: 'Second Semester',
      termEndDate: '2026-07-15',
      holidayModeOverride: 'auto',
      holidayKindOverride: null,
    });
    assert.equal(dayAfterSem2.isHoliday, true);
    assert.equal(dayAfterSem2.holidayKind, 'end_of_year');

    const manualOff = resolveEffectiveHolidayState({
      todayDate: '2026-08-01',
      semester: 'Second Semester',
      termEndDate: '2026-07-15',
      holidayModeOverride: 'off',
      holidayKindOverride: null,
    });
    assert.equal(manualOff.isHoliday, false);
    assert.equal(manualOff.reason, 'manual_off');

    const manualOn = resolveEffectiveHolidayState({
      todayDate: '2026-01-10',
      semester: 'First Semester',
      termEndDate: '2026-03-15',
      holidayModeOverride: 'on',
      holidayKindOverride: 'end_of_year',
    });
    assert.equal(manualOn.isHoliday, true);
    assert.equal(manualOn.reason, 'manual_on');
    assert.equal(manualOn.holidayKind, 'end_of_year');
  });

  it('matches result rows to enrolled courses and flags CA/credit mismatches or unregistered rows', () => {
    const match = matchResultRowsToEnrolledCourses(
      [
        { courseCode: 'CSC 201', creditValue: 4, caMark: 20 },
        { courseCode: 'MAT201', creditValue: 3, caMark: 11 },
        { courseCode: 'PHY101', creditValue: 3, caMark: 18 },
      ],
      [
        {
          id: 'c1',
          courseCode: 'CSC201',
          courseName: 'Data Structures',
          creditValue: 4,
          enrollmentType: 'regular',
          caMark: 20,
          caMaxMark: 30,
          academicYear: '2026/2027',
          semester: 'First Semester',
        },
        {
          id: 'c2',
          courseCode: 'MAT201',
          courseName: 'Linear Algebra',
          creditValue: 4,
          enrollmentType: 'resit',
          caMark: 18,
          caMaxMark: 30,
          academicYear: '2026/2027',
          semester: 'First Semester',
        },
      ],
    );

    assert.equal(match.matchedCount, 1);
    assert.equal(match.mismatchCount, 1);
    assert.equal(match.unregisteredCount, 1);
    assert.equal(match.rows[0].matchStatus, 'matched');
    assert.equal(match.rows[1].matchStatus, 'both_mismatch');
    assert.equal(match.rows[2].matchStatus, 'unregistered');
  });

  it('builds chronological cross-semester attempt history for resits and carry-overs', () => {
    const history = buildCrossSemesterAttemptHistory({
      verifiedAttempts: [
        {
          resultId: 'r1',
          academicYear: '2025/2026',
          semester: 'First Semester',
          courseCode: 'MAT201',
          courseName: 'Linear Algebra',
          creditValue: 4,
          caMark: 8,
          examMark: 25,
          mark: 33,
          grade: 'F',
          earnsCredit: false,
          verifiedAt: '2026-02-01T10:00:00Z',
        },
        {
          resultId: 'r2',
          academicYear: '2026/2027',
          semester: 'First Semester',
          courseCode: 'MAT201',
          courseName: 'Linear Algebra',
          creditValue: 4,
          caMark: 22,
          examMark: 48,
          mark: 70,
          grade: 'A',
          earnsCredit: true,
          verifiedAt: '2027-02-01T10:00:00Z',
        },
      ],
      enrolledAttempts: [
        {
          id: 'e1',
          academicYear: '2026/2027',
          semester: 'Second Semester',
          courseCode: 'CSC205',
          courseName: 'Operating Systems',
          creditValue: 4,
          enrollmentType: 'carry_over',
          originSemesterLabel: '2025/2026 Second Semester',
          caMark: 10,
          caMaxMark: 30,
          caUpdatedAt: '2027-04-01T10:00:00Z',
          isUpcomingPreview: false,
        },
      ],
      savedResits: {
        CSC205: { status: 'registered', kind: 'carry_over', targetSemester: 'Second Semester', note: 'Clear before Year 3' },
      },
    });

    assert.equal(history.length, 2);
    const mat = history.find((g) => g.courseCode === 'MAT201');
    const csc = history.find((g) => g.courseCode === 'CSC205');
    assert.ok(mat);
    assert.equal(mat.isResolved, true);
    assert.equal(mat.attempts.length, 2);
    assert.equal(mat.attempts[1].attemptType, 'resit');
    assert.ok(csc);
    assert.equal(csc.isResolved, false);
    assert.equal(csc.kind, 'carry_over');

    // Stale manual 'passed' without verified passing attempt must stay unresolved
    const manualPassedIgnored = buildCrossSemesterAttemptHistory({
      verifiedAttempts: [
        {
          resultId: 'r-fail',
          academicYear: '2025/2026',
          semester: 'Second Semester',
          courseCode: 'EEE202',
          courseName: 'Signals',
          creditValue: 3,
          caMark: 8,
          examMark: 15,
          mark: 23,
          grade: 'F',
          earnsCredit: false,
          verifiedAt: '2026-07-01T10:00:00Z',
        },
      ],
      enrolledAttempts: [
        {
          id: 'e2',
          academicYear: '2026/2027',
          semester: 'First Semester',
          courseCode: 'EEE201',
          courseName: 'Circuits',
          creditValue: 3,
          enrollmentType: 'resit',
          originSemesterLabel: '2025/2026 First Semester',
          caMark: 15,
          caMaxMark: 30,
          caUpdatedAt: null,
          isUpcomingPreview: false,
        },
      ],
      savedResits: {
        EEE201: { status: 'passed', kind: 'resit', targetSemester: null, note: null },
        EEE202: { status: 'passed', kind: 'resit', targetSemester: null, note: null },
      },
    });
    const eee201 = manualPassedIgnored.find((g) => g.courseCode === 'EEE201')!;
    const eee202 = manualPassedIgnored.find((g) => g.courseCode === 'EEE202')!;
    assert.equal(eee201.isResolved, false);
    assert.equal(eee201.effectiveStatus, 'registered');
    assert.equal(eee202.isResolved, false);
    assert.equal(eee202.effectiveStatus, 'pending');
  });

  it('scores local early course risk from CA, enrollment type, quiz misses, and study time', () => {
    const high = computeLocalCourseRiskLevel({
      caMark: 9,
      caMaxMark: 30,
      creditValue: 4,
      enrollmentType: 'carry_over',
      weekStudyMinutes: 30,
      quizMissCount: 2,
    });
    assert.equal(high.level, 'high');

    const low = computeLocalCourseRiskLevel({
      caMark: 24,
      caMaxMark: 30,
      creditValue: 3,
      enrollmentType: 'regular',
      weekStudyMinutes: 180,
      quizMissCount: 0,
    });
    assert.equal(low.level, 'low');
  });
});

describe('Phase 12 Registration PDF local parser', () => {
  it('extracts courses, credits, and resit/carry-over flags from Form B text', () => {
    const raw = `
      University of Buea
      Student Name: Jane Doe
      Matricule: FE22A045
      Course Code Course Title Credit Status
      CSC201 Data Structures and Algorithms 4 Compulsory
      MAT201 Linear Algebra 3 Resit
      CSC205 Operating Systems 4 Carry-over
      Total Credits: 11
    `;
    const courses = parseRegistrationTextLocally(raw);
    assert.equal(courses.length, 3);
    assert.equal(courses[0].courseCode, 'CSC201');
    assert.equal(courses[0].creditValue, 4);
    assert.equal(courses[0].enrollmentType, 'regular');
    assert.equal(courses[1].enrollmentType, 'resit');
    assert.equal(courses[2].enrollmentType, 'carry_over');
  });
});

describe('Phase 12 AI JSON schema validation & privacy', () => {
  it('accepts harmless JSON slips (fences, bare arrays) and rejects malformed shapes', () => {
    const bareArray = '```json\n[{"courseCode":"csc201","courseName":"Data Structures","creditValue":"4","enrollmentType":"carry over"}]\n```';
    const parsedPdf = parseRegistrationPdfJson(bareArray);
    assert.equal(parsedPdf.courses[0].courseCode, 'CSC201');
    assert.equal(parsedPdf.courses[0].creditValue, 4);
    assert.equal(parsedPdf.courses[0].enrollmentType, 'carry_over');

    const outlook = parseAcademicOutlookJson(
      JSON.stringify({
        summary: 'Stay focused on core courses and clear your resit.',
        priorityRisks: [],
        nextTermFoundations: [],
        actionSteps: ['Complete one practice quiz this week.'],
      }),
    );
    assert.equal(outlook.actionSteps.length, 1);

    const holiday = parseHolidayPrepJson(
      JSON.stringify({
        headline: 'Balanced break preparation',
        strategyNote: 'Review weak topics lightly each morning.',
      }),
    );
    assert.deepEqual(holiday.suggestedCourses, []);

    const parentBrief = parseParentBriefJson(
      JSON.stringify({
        summary: 'Child 1 is studying steadily this week.',
        strengths: ['Consistent streak'],
      }),
    );
    assert.equal(parentBrief.focusAreas.length, 0);

    assert.throws(() => parseAcademicOutlookJson('{"summary":"hi"}'));
  });

  it('never leaks real student names, matricules, or private goals in parent context prompt', () => {
    const ctx: UnifiedAcademicContext = {
      mode: 'parent',
      profile: {
        institution: 'University of Buea',
        faculty: 'Faculty of Science',
        department: 'Computer Science',
        programLevel: 'Level 200',
        specialization: 'Software Engineering',
        academicGoals: null,
        academicYear: '2026/2027',
        semester: 'First Semester',
        effectiveHoliday: {
          isHoliday: false,
          reason: 'active_term',
          holidayKind: null,
          effectiveEndDate: '2027-02-01',
          label: 'Active Term (First Semester)',
        },
      },
      enrolledCourses: [],
      gpaSummary: {
        latestGpa: '3.40',
        scaleLabel: 'UB /4.0',
        trend: 'Up by 0.20',
        verifiedResultCount: 2,
        weakCourses: [],
      },
      resitsAndCarryOvers: [],
      focusSummary: {
        hoursThisWeek: 6.5,
        weeklyTargetHours: 10,
        streakDays: 4,
        underStudiedCourses: [],
      },
      quizWeakTopics: [],
      studyNoteTitles: [],
      upcomingDeadlines: [],
      sourcesSummary: [],
    };
    const serialized = serializeAcademicContextForPrompt(ctx);
    assert.ok(serialized.includes('Computer Science'));
    assert.ok(serialized.includes('Child 1'));
    assert.ok(!serialized.includes('energy'));
    assert.ok(!serialized.includes('heavyDay'));
    assert.ok(!serialized.includes('matricule'));
  });
});
