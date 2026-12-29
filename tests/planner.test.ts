import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  FREE_DAY_MAX_MINUTES,
  MAX_STUDY_BLOCK_MINUTES,
  MIN_INTER_SESSION_GAP_MINUTES,
  MIN_STUDY_BLOCK_MINUTES,
  SCHOOL_DAY_MAX_MINUTES,
  computeSevenDayFatigueAdjustment,
  computeStudyBudgetMinutes,
  generateDailyStudyPlan,
  isSubjectSuppressed,
  parseTimeToMinutes,
  rankCourseCandidates,
  resolveBedtimeMinutes,
  validateEditedPlanItemTime,
  validateGeneratedPlanSchedule,
  type DismissalStat,
  type PlannerCourseInput,
  type PlannerDeadlineInput,
  type PlannerSettingsInput,
} from '../server/modules/planner/plannerEngine.js';
import {
  buildPiiFreeSchedulePromptPayload,
  orchestrateAiScheduleWithSingleRetry,
} from '../server/modules/ai/plannerAi.service.js';
import type { AiProviderAdapter, ResolvedAiProvider } from '../server/modules/ai/adapters.js';
import type { AiProviderType } from '../server/modules/ai/presets.js';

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

describe('Part 2 Session-Based Planner, AI Validation & Retry/Fallback', () => {
  const SESSION_SETTINGS: PlannerSettingsInput = {
    usualLeaveTime: '08:00',
    usualReturnTime: '15:30',
    bedtime: '22:30',
    wakeTime: '06:30',
    meals: [
      { id: 'breakfast', label: 'Breakfast', startTime: '07:00', endTime: '07:30' },
      { id: 'lunch', label: 'Lunch', startTime: '13:00', endTime: '13:45' },
      { id: 'dinner', label: 'Dinner', startTime: '19:30', endTime: '20:15' },
    ],
    preferredSessions: ['morning', 'afternoon', 'night'],
    sessionWindows: {
      morning: { startTime: '08:00', endTime: '12:00' },
      afternoon: { startTime: '14:00', endTime: '18:00' },
      night: { startTime: '18:45', endTime: '22:00' },
    },
    preferredBlockMinutes: 45,
    fixedCommitments: [],
    relaxationActivities: [{ id: 'r1', label: 'Evening walk', durationMinutes: 25 }],
  };

  it('plans free days in sessions around ~2.5-3.5h, protects meals, and keeps >=45m between sessions', () => {
    const courses = [
      makeCourse({ courseCode: 'CSC201', courseName: 'Algorithms', creditValue: 4, isWeak: true, grade: 'D' }),
      makeCourse({ courseCode: 'MTH202', courseName: 'Real Analysis', creditValue: 4, missingWeeklyHours: 2 }),
      makeCourse({ courseCode: 'PHY204', courseName: 'Optics', creditValue: 3 }),
    ];

    const freePlan = generateDailyStudyPlan({
      settings: SESSION_SETTINGS,
      checkin: {
        planDate: '2026-12-26', // Saturday
        dayType: 'free_day',
        isSchoolDay: false,
        returnTime: null,
        energy: 'ok',
        heavyDay: false,
      },
      courses,
      deadlines: [],
      dismissalStats: [],
    });

    assert.equal(freePlan.capMinutes, FREE_DAY_MAX_MINUTES);
    // Realistic free-day pacing (~2.5-3.5h), NOT a 5h marathon
    assert.ok(freePlan.plannedStudyMinutes >= 135 && freePlan.plannedStudyMinutes <= 225);

    const studyItems = freePlan.items.filter((i) => i.itemType === 'study');
    assert.ok(studyItems.length >= 2);
    const periods = new Set(studyItems.map((s) => s.sessionPeriod));
    assert.ok(periods.size >= 2, 'Free day should spread study across multiple sessions');

    // Never overlaps meals
    for (const s of studyItems) {
      const start = parseTimeToMinutes(s.startTime)!;
      const end = parseTimeToMinutes(s.endTime)!;
      for (const meal of SESSION_SETTINGS.meals!) {
        const ms = parseTimeToMinutes(meal.startTime)!;
        const me = parseTimeToMinutes(meal.endTime)!;
        assert.equal(start < me && end > ms, false, `Block ${s.startTime}-${s.endTime} overlapped ${meal.label}`);
      }
    }

    // Inter-session rest >= MIN_INTER_SESSION_GAP_MINUTES (45 min)
    const validation = validateGeneratedPlanSchedule(freePlan, {
      planDate: '2026-12-26',
      dayType: 'free_day',
      returnTime: null,
      settings: SESSION_SETTINGS,
      allowedCourseCodes: courses.map((c) => c.courseCode),
    });
    assert.equal(validation.ok, true, `Expected valid free-day plan, got errors: ${validation.errors.join('; ')}`);

    // Check explicit gap >= 45m between distinct sessions
    const orderedSessions = ['morning', 'afternoon', 'night'] as const;
    const ranges = orderedSessions
      .map((p) => {
        const blocks = studyItems.filter((i) => i.sessionPeriod === p);
        if (blocks.length === 0) return null;
        return {
          p,
          firstStart: Math.min(...blocks.map((b) => parseTimeToMinutes(b.startTime)!)),
          lastEnd: Math.max(...blocks.map((b) => parseTimeToMinutes(b.endTime)!)),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    for (let i = 1; i < ranges.length; i += 1) {
      assert.ok(
        ranges[i].firstStart - ranges[i - 1].lastEnd >= MIN_INTER_SESSION_GAP_MINUTES,
        `Gap between ${ranges[i - 1].p} and ${ranges[i].p} must be >= ${MIN_INTER_SESSION_GAP_MINUTES} min`,
      );
    }
  });

  it('adapts load downward after consecutive heavy recent 7-day study sessions', () => {
    const recentHeavy = [
      { planDate: '2026-12-25', studyMinutes: 240 },
      { planDate: '2026-12-24', studyMinutes: 220 },
      { planDate: '2026-12-23', studyMinutes: 190 },
      { planDate: '2026-12-22', studyMinutes: 185 },
      { planDate: '2026-12-21', studyMinutes: 180 },
      { planDate: '2026-12-20', studyMinutes: 190 },
    ];
    const fatigue = computeSevenDayFatigueAdjustment(recentHeavy, '2026-12-26', false);
    assert.ok(fatigue.multiplier < 1);
    assert.ok(fatigue.note);

    const freshBudget = computeStudyBudgetMinutes({
      isSchoolDay: false,
      dayType: 'free_day',
      energy: 'ok',
      heavyDay: false,
      lateByMinutes: 0,
    });
    const fatiguedBudget = computeStudyBudgetMinutes({
      isSchoolDay: false,
      dayType: 'free_day',
      energy: 'ok',
      heavyDay: false,
      lateByMinutes: 0,
      recent7Days: recentHeavy,
      planDate: '2026-12-26',
    });
    assert.ok(fatiguedBudget.budgetMinutes < freshBudget.budgetMinutes);
  });

  it('strips PII from AI prompt payload and retries once on invalid AI schedule before falling back cleanly', async () => {
    const courses = [makeCourse({ courseCode: 'CSC201', courseName: 'Algorithms', creditValue: 4 })];
    const input = {
      settings: SESSION_SETTINGS,
      checkin: {
        planDate: '2026-12-24', // Thursday (school day 08:00-15:30)
        dayType: 'school_day' as const,
        isSchoolDay: true,
        returnTime: '15:30',
        energy: 'ok' as const,
        heavyDay: false,
      },
      courses,
      deadlines: [],
      dismissalStats: [],
      recent7Days: [],
      weakTopics: [],
      academicDepartment: 'Computer Science',
      academicLevel: '200',
      instruction: 'Focus afternoon session',
    };

    const payloadJson = JSON.stringify(buildPiiFreeSchedulePromptPayload(input));
    assert.equal('displayName' in JSON.parse(payloadJson), false);
    assert.equal('username' in JSON.parse(payloadJson), false);
    assert.equal('matricule' in JSON.parse(payloadJson), false);
    assert.equal('parent' in JSON.parse(payloadJson), false);

    const provider: ResolvedAiProvider = {
      id: 'prov-1',
      name: 'MockAI',
      providerType: 'gemini',
      model: 'mock-model',
      apiKey: 'secret',
      supportsVision: false,
      priority: 1,
      source: 'env',
    };

    // Case A: First AI output overlaps school hours (10:00-10:45) + unknown course -> server rejects -> retry fixes it
    let calls = 0;
    const retrySuccessAdapter: Record<AiProviderType, AiProviderAdapter> = {
      gemini: {
        providerType: 'gemini',
        generate: async () => {
          calls += 1;
          if (calls === 1) {
            return {
              text: JSON.stringify({
                whyPlan: 'Bad schedule during school',
                summaryNote: 'Bad schedule',
                sessions: [
                  {
                    period: 'morning',
                    blocks: [
                      {
                        courseCode: 'FAKE999',
                        startTime: '10:00',
                        endTime: '10:45',
                        suggestedTopic: 'Invalid',
                        reason: 'Should be rejected',
                      },
                    ],
                  },
                ],
                relax: null,
              }),
            };
          }
          return {
            text: JSON.stringify({
              whyPlan: 'Clean afternoon block after school rest',
              summaryNote: 'Afternoon session',
              sessions: [
                {
                  period: 'afternoon',
                  blocks: [
                    {
                      courseCode: 'CSC201',
                      startTime: '16:15',
                      endTime: '17:00',
                      suggestedTopic: 'Trees & recursion',
                      reason: 'Core algorithms review',
                    },
                  ],
                },
              ],
              relax: { label: 'Evening walk', startTime: '21:15', endTime: '21:40' },
            }),
          };
        },
      },
      openai: { providerType: 'openai', generate: async () => ({ text: '{}' }) },
      claude: { providerType: 'claude', generate: async () => ({ text: '{}' }) },
      deepseek: { providerType: 'deepseek', generate: async () => ({ text: '{}' }) },
      openai_compatible: { providerType: 'openai_compatible', generate: async () => ({ text: '{}' }) },
    };

    const retryOutcome = await orchestrateAiScheduleWithSingleRetry({
      providers: [provider],
      input,
      suppressed: [],
      allowedCourseCodes: ['CSC201'],
      adapters: retrySuccessAdapter,
    });
    assert.equal(retryOutcome.ok, true);
    if (retryOutcome.ok) {
      assert.equal(retryOutcome.retriedInvalidSchedule, true);
      assert.equal(retryOutcome.plan.planSource, 'ai');
    }
    assert.equal(calls, 2);

    // Case B: Persistent malformed JSON / rule violation returns ok: false so service falls back to rules
    const badJsonAdapter: Record<AiProviderType, AiProviderAdapter> = {
      ...retrySuccessAdapter,
      gemini: {
        providerType: 'gemini',
        generate: async () => ({ text: 'not valid json at all' }),
      },
    };
    const badOutcome = await orchestrateAiScheduleWithSingleRetry({
      providers: [provider],
      input,
      suppressed: [],
      allowedCourseCodes: ['CSC201'],
      adapters: badJsonAdapter,
    });
    assert.equal(badOutcome.ok, false);
  });

  it('rejects manual time edits that overlap meals or other items', () => {
    const mealOverlap = validateEditedPlanItemTime({
      itemId: 'item-1',
      itemType: 'study',
      startTime: '13:15',
      endTime: '14:00',
      otherItems: [],
      settings: SESSION_SETTINGS,
      planDate: '2026-12-26',
      dayType: 'free_day',
      returnTime: null,
    });
    assert.equal(mealOverlap.ok, false);

    const validEdit = validateEditedPlanItemTime({
      itemId: 'item-1',
      itemType: 'study',
      startTime: '15:00',
      endTime: '15:45',
      otherItems: [{ id: 'item-2', title: 'Other', startTime: '16:00', endTime: '16:45' }],
      settings: SESSION_SETTINGS,
      planDate: '2026-12-26',
      dayType: 'free_day',
      returnTime: null,
    });
    assert.equal(validEdit.ok, true);
    if (validEdit.ok) {
      assert.equal(validEdit.durationMinutes, 45);
      assert.equal(validEdit.sessionPeriod, 'afternoon');
    }
  });
});

