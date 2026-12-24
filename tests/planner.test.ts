import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  FREE_DAY_MAX_MINUTES,
  MAX_STUDY_BLOCK_MINUTES,
  MIN_STUDY_BLOCK_MINUTES,
  SCHOOL_DAY_MAX_MINUTES,
  computeStudyBudgetMinutes,
  generateDailyStudyPlan,
  isSubjectSuppressed,
  parseTimeToMinutes,
  rankCourseCandidates,
  resolveBedtimeMinutes,
  type DismissalStat,
  type PlannerCourseInput,
  type PlannerDeadlineInput,
  type PlannerSettingsInput,
} from '../server/modules/planner/plannerEngine.js';

const BASE_SETTINGS: PlannerSettingsInput = {
  usualLeaveTime: '07:30',
  usualReturnTime: '15:30',
  bedtime: '22:00',
  fixedCommitments: [],
  relaxationActivities: [
    { id: 'r1', label: 'Listen to music', durationMinutes: 25 },
    { id: 'r2', label: 'Short walk', durationMinutes: 20 },
  ],
};

function makeCourse(overrides: Partial<PlannerCourseInput> & { courseCode: string }): PlannerCourseInput {
  return {
    courseName: overrides.courseCode,
    creditValue: 3,
    grade: 'B',
    percentMark: 70,
    earnsCredit: true,
    isWeak: false,
    isResit: false,
    resitStatus: null,
    missingWeeklyHours: 0,
    excluded: false,
    ...overrides,
  };
}

function makeDeadline(
  overrides: Partial<PlannerDeadlineInput> & { id: string; courseCode: string; dueDate: string },
): PlannerDeadlineInput {
  return {
    courseName: overrides.courseCode,
    kind: 'assignment',
    title: 'Task',
    isCompleted: false,
    ...overrides,
  };
}

describe('Phase 8 Adaptive Study Planner Engine', () => {
  it('ranks exams, deadlines, resits, weak grades, credits, and missing hours by priority', () => {
    const planDate = '2026-12-24'; // Thursday
    const courses: PlannerCourseInput[] = [
      makeCourse({ courseCode: 'STRONG1', creditValue: 2, grade: 'A', missingWeeklyHours: 0 }),
      makeCourse({ courseCode: 'MISSING1', creditValue: 4, grade: 'B', missingWeeklyHours: 3.5 }),
      makeCourse({ courseCode: 'WEAK1', creditValue: 3, grade: 'F', earnsCredit: false, isWeak: true }),
      makeCourse({
        courseCode: 'RESIT1',
        creditValue: 3,
        grade: 'F',
        earnsCredit: false,
        isWeak: true,
        isResit: true,
        resitStatus: 'registered',
      }),
      makeCourse({ courseCode: 'EXAM1', creditValue: 3, grade: 'B' }),
      makeCourse({ courseCode: 'ASSIGN1', creditValue: 3, grade: 'B' }),
    ];

    const deadlines: PlannerDeadlineInput[] = [
      makeDeadline({ id: 'd1', courseCode: 'EXAM1', kind: 'exam', title: 'Final Exam', dueDate: '2026-12-25' }),
      makeDeadline({ id: 'd2', courseCode: 'ASSIGN1', kind: 'assignment', title: 'Lab Report', dueDate: '2026-12-25' }),
    ];

    const ranked = rankCourseCandidates({ planDate, courses, deadlines, dismissalStats: [] });
    const scoreOf = (code: string) => ranked.find((r) => r.courseCode === code)!.score;

    // Exam beats assignment at equal closeness
    assert.ok(scoreOf('EXAM1') > scoreOf('ASSIGN1'));
    // Resit beats weak-only course
    assert.ok(scoreOf('RESIT1') > scoreOf('WEAK1'));
    // Weak beats strong course
    assert.ok(scoreOf('WEAK1') > scoreOf('STRONG1'));
    // Credits + missing weekly hours beat strong course with 0 missing
    assert.ok(scoreOf('MISSING1') > scoreOf('STRONG1'));
  });

  it('caps school days at 3h (180 min) and free days at 5h (300 min) with 25-50 min blocks', () => {
    const courses = [
      makeCourse({ courseCode: 'MTH201', courseName: 'Linear Algebra', creditValue: 4, isWeak: true, grade: 'F', earnsCredit: false, missingWeeklyHours: 4 }),
      makeCourse({ courseCode: 'CSC202', courseName: 'Data Structures', creditValue: 4, isWeak: true, grade: 'D', earnsCredit: false, missingWeeklyHours: 3 }),
      makeCourse({ courseCode: 'PHY201', courseName: 'Electromagnetism', creditValue: 3, missingWeeklyHours: 2 }),
    ];

    const schoolPlan = generateDailyStudyPlan({
      settings: BASE_SETTINGS,
      checkin: {
        planDate: '2026-12-24',
        isSchoolDay: true,
        returnTime: '15:00',
        energy: 'high',
        heavyDay: false,
      },
      courses,
      deadlines: [],
      dismissalStats: [],
    });

    assert.equal(schoolPlan.capMinutes, SCHOOL_DAY_MAX_MINUTES);
    assert.ok(schoolPlan.plannedStudyMinutes <= SCHOOL_DAY_MAX_MINUTES);
    assert.ok(schoolPlan.plannedStudyMinutes > 0);
    assert.equal(schoolPlan.items[0]?.itemType, 'rest', 'School day should start with rest after school');
    const schoolRelax = schoolPlan.items.filter((i) => i.itemType === 'relax');
    assert.equal(schoolRelax.length, 1, 'Plan should include exactly one relaxation activity');

    for (const item of schoolPlan.items.filter((i) => i.itemType === 'study')) {
      assert.ok(item.durationMinutes >= MIN_STUDY_BLOCK_MINUTES);
      assert.ok(item.durationMinutes <= MAX_STUDY_BLOCK_MINUTES);
      assert.ok(item.reason.length > 0);
    }

    const freePlan = generateDailyStudyPlan({
      settings: { ...BASE_SETTINGS, bedtime: '23:00' },
      checkin: {
        planDate: '2026-12-26', // Saturday
        isSchoolDay: false,
        returnTime: null,
        energy: 'high',
        heavyDay: false,
      },
      courses,
      deadlines: [],
      dismissalStats: [],
    });

    assert.equal(freePlan.capMinutes, FREE_DAY_MAX_MINUTES);
    assert.ok(freePlan.plannedStudyMinutes <= FREE_DAY_MAX_MINUTES);
    assert.ok(freePlan.plannedStudyMinutes > schoolPlan.plannedStudyMinutes);
    assert.equal(freePlan.items.filter((i) => i.itemType === 'relax').length, 1);
    for (const item of freePlan.items.filter((i) => i.itemType === 'study')) {
      assert.ok(item.durationMinutes >= MIN_STUDY_BLOCK_MINUTES);
      assert.ok(item.durationMinutes <= MAX_STUDY_BLOCK_MINUTES);
    }
  });

  it('reduces workload for low energy, heavy day, and late return', () => {
    const highNormal = computeStudyBudgetMinutes({
      isSchoolDay: true,
      energy: 'high',
      heavyDay: false,
      lateByMinutes: 0,
    });
    const lowEnergy = computeStudyBudgetMinutes({
      isSchoolDay: true,
      energy: 'low',
      heavyDay: false,
      lateByMinutes: 0,
    });
    const heavyDay = computeStudyBudgetMinutes({
      isSchoolDay: true,
      energy: 'ok',
      heavyDay: true,
      lateByMinutes: 0,
    });
    const lateReturn = computeStudyBudgetMinutes({
      isSchoolDay: true,
      energy: 'ok',
      heavyDay: false,
      lateByMinutes: 95,
    });
    const lowHeavyLate = computeStudyBudgetMinutes({
      isSchoolDay: true,
      energy: 'low',
      heavyDay: true,
      lateByMinutes: 100,
    });

    assert.equal(highNormal.budgetMinutes, 180);
    assert.ok(lowEnergy.budgetMinutes < highNormal.budgetMinutes);
    assert.ok(heavyDay.budgetMinutes < highNormal.budgetMinutes);
    assert.ok(lateReturn.budgetMinutes < highNormal.budgetMinutes);
    assert.ok(lowHeavyLate.budgetMinutes < lowEnergy.budgetMinutes);
    assert.ok(lowHeavyLate.budgetMinutes >= MIN_STUDY_BLOCK_MINUTES);
    assert.ok(lowEnergy.adjustmentNote?.includes('Low energy'));
    assert.ok(lateReturn.adjustmentNote?.includes('Late return'));
  });

  it('never schedules anything after bedtime and handles past-midnight bedtimes', () => {
    assert.equal(resolveBedtimeMinutes('00:30'), 1470);
    assert.equal(resolveBedtimeMinutes('22:00'), 1320);

    const courses = [makeCourse({ courseCode: 'BIO101', creditValue: 3, isWeak: true, grade: 'D' })];

    // Normal bedtime 21:30, return at 19:30 -> every item ends at or before 21:30
    const eveningPlan = generateDailyStudyPlan({
      settings: { ...BASE_SETTINGS, bedtime: '21:30' },
      checkin: {
        planDate: '2026-12-24',
        isSchoolDay: true,
        returnTime: '19:30',
        energy: 'high',
        heavyDay: false,
      },
      courses,
      deadlines: [],
      dismissalStats: [],
    });

    const bedtimeMin = resolveBedtimeMinutes('21:30');
    for (const item of eveningPlan.items) {
      const endMin = parseTimeToMinutes(item.endTime)!;
      const adjustedEnd = endMin < 6 * 60 ? endMin + 1440 : endMin;
      assert.ok(adjustedEnd <= bedtimeMin, `Item ${item.title} ended at ${item.endTime}, after bedtime 21:30`);
    }

    // Past-bedtime return -> schedules zero items
    const tooLatePlan = generateDailyStudyPlan({
      settings: { ...BASE_SETTINGS, bedtime: '21:30' },
      checkin: {
        planDate: '2026-12-24',
        isSchoolDay: true,
        returnTime: '21:20',
        energy: 'ok',
        heavyDay: false,
      },
      courses,
      deadlines: [],
      dismissalStats: [],
    });
    assert.equal(tooLatePlan.items.length, 0);
    assert.equal(tooLatePlan.plannedStudyMinutes, 0);
  });

  it('avoids fixed commitments on matching days of the week', () => {
    // 2026-12-24 is Thursday (dayOfWeek = 4)
    const settingsWithCommitment: PlannerSettingsInput = {
      ...BASE_SETTINGS,
      bedtime: '22:00',
      fixedCommitments: [
        {
          id: 'c1',
          label: 'Football practice',
          days: [4],
          startTime: '16:00',
          endTime: '18:00',
        },
      ],
    };

    const plan = generateDailyStudyPlan({
      settings: settingsWithCommitment,
      checkin: {
        planDate: '2026-12-24',
        isSchoolDay: true,
        returnTime: '15:30',
        energy: 'ok',
        heavyDay: false,
      },
      courses: [makeCourse({ courseCode: 'CSC101', creditValue: 4, missingWeeklyHours: 2 })],
      deadlines: [],
      dismissalStats: [],
    });

    for (const item of plan.items) {
      const s = parseTimeToMinutes(item.startTime)!;
      const e = parseTimeToMinutes(item.endTime)!;
      const overlapsCommitment = s < 18 * 60 && e > 16 * 60;
      assert.equal(overlapsCommitment, false, `Item ${item.title} (${item.startTime}-${item.endTime}) overlapped commitment 16:00-18:00`);
    }
  });

  it('suppresses often-dismissed suggestions while keeping urgent deadlines and resits', () => {
    const dismissedOften: DismissalStat = {
      subjectKey: 'course:ART101',
      label: 'ART101',
      itemType: 'study',
      acceptedCount: 1,
      postponedCount: 0,
      dismissedCount: 4,
    };
    const urgentDismissed: DismissalStat = {
      subjectKey: 'course:MTH101',
      label: 'MTH101',
      itemType: 'study',
      acceptedCount: 0,
      postponedCount: 0,
      dismissedCount: 5,
    };
    const resitDismissed: DismissalStat = {
      subjectKey: 'course:PHY101',
      label: 'PHY101',
      itemType: 'study',
      acceptedCount: 0,
      postponedCount: 1,
      dismissedCount: 3,
    };

    assert.equal(isSubjectSuppressed(dismissedOften), true);
    assert.equal(
      isSubjectSuppressed({
        subjectKey: 'course:OK',
        label: 'OK',
        itemType: 'study',
        acceptedCount: 5,
        postponedCount: 0,
        dismissedCount: 2,
      }),
      false,
    );

    const plan = generateDailyStudyPlan({
      settings: BASE_SETTINGS,
      checkin: {
        planDate: '2026-12-24',
        isSchoolDay: true,
        returnTime: '15:30',
        energy: 'ok',
        heavyDay: false,
      },
      courses: [
        makeCourse({ courseCode: 'ART101', courseName: 'Art History', creditValue: 2 }),
        makeCourse({ courseCode: 'MTH101', courseName: 'Calculus', creditValue: 4 }),
        makeCourse({ courseCode: 'PHY101', courseName: 'Physics', creditValue: 3, isResit: true, resitStatus: 'pending' }),
      ],
      deadlines: [
        makeDeadline({ id: 'u1', courseCode: 'MTH101', kind: 'exam', title: 'Midterm', dueDate: '2026-12-26' }),
      ],
      dismissalStats: [dismissedOften, urgentDismissed, resitDismissed],
    });

    assert.ok(plan.suppressed.some((s) => s.subjectKey === 'course:ART101'));
    assert.ok(!plan.suppressed.some((s) => s.subjectKey === 'course:MTH101'), 'Urgent exam must not be suppressed');
    assert.ok(!plan.suppressed.some((s) => s.subjectKey === 'course:PHY101'), 'Active resit must not be suppressed');
    assert.ok(!plan.items.some((i) => i.courseCode === 'ART101'));
  });
});
