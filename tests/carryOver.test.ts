import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CARRY_OVER_LIGHT_BLOCK_MAX_MINUTES,
  CARRY_OVER_LIGHT_PRIORITY_SCORE,
  carryOverTargetDays,
  getNextAcademicYear,
  getOppositeSemester,
  planCarryOverAutoAdd,
  shouldIncludeCarryOverToday,
} from '../server/modules/academics/carryOver.js';
import {
  generateDailyStudyPlan,
  rankCourseCandidates,
  type PlannerCourseInput,
  type PlannerSettingsInput,
} from '../server/modules/planner/plannerEngine.js';

const BASE_SETTINGS: PlannerSettingsInput = {
  usualLeaveTime: '07:30',
  usualReturnTime: '15:00',
  bedtime: '22:30',
  wakeTime: '06:30',
  preferredSessions: ['afternoon', 'night'],
  preferredBlockMinutes: 60,
  fixedCommitments: [],
  relaxationActivities: [{ id: 'walk', label: 'Short walk', durationMinutes: 20 }],
};

describe('Part 3 carry-over auto-add & semester move helpers', () => {
  it('computes next academic year and opposite semester reliably', () => {
    assert.equal(getNextAcademicYear('2025/2026'), '2026/2027');
    assert.equal(getNextAcademicYear('2024-2025'), '2025/2026');
    assert.equal(getNextAcademicYear('invalid'), null);

    assert.equal(getOppositeSemester('First Semester'), 'Second Semester');
    assert.equal(getOppositeSemester('Second Semester'), 'First Semester');
  });

  it('auto-adds failed courses from both semesters to First Semester of next year without duplicating', () => {
    const failed = [
      {
        courseCode: 'MTH101',
        courseName: 'Fake Calculus I',
        creditValue: 4,
        originAcademicYear: '2025/2026',
        originSemester: 'First Semester',
      },
      {
        courseCode: 'PHY102',
        courseName: 'Fake Optics',
        creditValue: 3,
        originAcademicYear: '2025/2026',
        originSemester: 'Second Semester',
      },
      {
        courseCode: 'CHM101',
        courseName: 'Fake Chemistry',
        creditValue: 3,
        originAcademicYear: '2025/2026',
        originSemester: 'First Semester',
      },
      {
        courseCode: 'BIO104',
        courseName: 'Fake Biology',
        creditValue: 2,
        originAcademicYear: '2025/2026',
        originSemester: 'Second Semester',
      },
      // Duplicate failure of the same course in the same year -> should only add once
      {
        courseCode: 'bio-104',
        courseName: 'Fake Biology Updated',
        creditValue: 2,
        originAcademicYear: '2025/2026',
        originSemester: 'Second Semester',
      },
    ];

    const existing = [
      // CHM101 already exists in First Semester next year
      { academicYear: '2026/2027', semester: 'First Semester', courseCode: 'chm-101' },
      // MTH101 was moved to Second Semester next year -> MUST NOT be re-added to First Semester!
      { academicYear: '2026/2027', semester: 'Second Semester', courseCode: 'MTH 101' },
    ];

    const planned = planCarryOverAutoAdd(failed, existing);

    assert.deepEqual(
      planned.map((p) => `${p.courseCode}:${p.targetAcademicYear}:${p.targetSemester}:${p.enrollmentType}`),
      [
        'BIO-104:2026/2027:First Semester:carry_over',
        'PHY102:2026/2027:First Semester:carry_over',
      ],
    );
    assert.equal(planned[0].courseName, 'Fake Biology Updated');
    assert.equal(planned[0].originSemesterLabel, '2025/2026 · Second Semester');
    assert.equal(planned[1].originSemesterLabel, '2025/2026 · Second Semester');
  });
});

describe('Part 3 carry-over planner priority & 1-2x/week light sessions', () => {
  it('enforces deterministic 2-day weekly cadence, spare time allowance, and exam override', () => {
    const [d1, d2] = carryOverTargetDays('PHY102');
    assert.notEqual(d1, d2);
    assert.equal(Math.abs(d2 - d1), 3);

    // Target day with < 2 sessions -> included
    assert.equal(
      shouldIncludeCarryOverToday({
        dayOfWeek: d1,
        courseCode: 'PHY102',
        weeklyCarryOverSessions: 0,
        hasUrgentExam: false,
        isSpareTimeDay: false,
      }),
      true,
    );
    // Non-target school day -> skipped
    const nonTarget = [0, 1, 2, 3, 4, 5, 6].find((d) => d !== d1 && d !== d2)!;
    assert.equal(
      shouldIncludeCarryOverToday({
        dayOfWeek: nonTarget,
        courseCode: 'PHY102',
        weeklyCarryOverSessions: 0,
        hasUrgentExam: false,
        isSpareTimeDay: false,
      }),
      false,
    );
    // Non-target spare-time day with < 2 sessions -> allowed
    assert.equal(
      shouldIncludeCarryOverToday({
        dayOfWeek: nonTarget,
        courseCode: 'PHY102',
        weeklyCarryOverSessions: 1,
        hasUrgentExam: false,
        isSpareTimeDay: true,
      }),
      true,
    );
    // Once 2 sessions done this week (no exam) -> capped even on target/spare day
    assert.equal(
      shouldIncludeCarryOverToday({
        dayOfWeek: d2,
        courseCode: 'PHY102',
        weeklyCarryOverSessions: 2,
        hasUrgentExam: false,
        isSpareTimeDay: true,
      }),
      false,
    );
    // Urgent exam overrides the weekly cap
    assert.equal(
      shouldIncludeCarryOverToday({
        dayOfWeek: nonTarget,
        courseCode: 'PHY102',
        weeklyCarryOverSessions: 2,
        hasUrgentExam: true,
        isSpareTimeDay: false,
      }),
      true,
    );
  });

  it('ranks non-active carry-overs strictly below active current courses unless an exam is soon', () => {
    const courses: PlannerCourseInput[] = [
      {
        courseCode: 'CSC201',
        courseName: 'Fake Data Structures',
        creditValue: 1,
        grade: null,
        percentMark: null,
        earnsCredit: null,
        isWeak: false,
        isResit: false,
        resitStatus: null,
        missingWeeklyHours: 0,
        excluded: false,
        isCarryOver: false,
        isActiveThisYear: true,
      },
      {
        courseCode: 'PHY102',
        courseName: 'Fake Optics Carry-over',
        creditValue: 6,
        grade: 'F',
        percentMark: 20,
        earnsCredit: false,
        isWeak: true,
        isResit: true,
        resitStatus: 'pending',
        missingWeeklyHours: 5,
        excluded: false,
        isCarryOver: true,
        isActiveThisYear: false,
        weeklyCarryOverSessions: 0,
      },
    ];

    const rankedNormal = rankCourseCandidates({
      planDate: '2026-11-02', // Monday
      courses,
      deadlines: [],
      dismissalStats: [],
    });

    assert.equal(rankedNormal[0].courseCode, 'CSC201');
    assert.equal(rankedNormal[1].courseCode, 'PHY102');
    assert.equal(rankedNormal[1].isCarryOverLight, true);
    assert.equal(rankedNormal[1].score, CARRY_OVER_LIGHT_PRIORITY_SCORE);
    assert.ok(rankedNormal[0].score > rankedNormal[1].score);

    // With an exam within 14 days, carry-over jumps above normal current course
    const rankedWithExam = rankCourseCandidates({
      planDate: '2026-11-02',
      courses,
      deadlines: [
        {
          id: 'dl-1',
          courseCode: 'PHY102',
          courseName: 'Fake Optics Carry-over',
          kind: 'exam',
          title: 'Carry-over exam',
          dueDate: '2026-11-08',
          isCompleted: false,
        },
      ],
      dismissalStats: [],
    });
    assert.equal(rankedWithExam[0].courseCode, 'PHY102');
    assert.equal(rankedWithExam[0].isCarryOverLight, false);
    assert.ok(rankedWithExam[0].score > rankedWithExam[1].score);
  });

  it('keeps carry-over blocks short (<= 35 min), max 1/day, and excludes after 2 weekly sessions', () => {
    const [targetDow] = carryOverTargetDays('PHY102');
    // Pick a Nov 2026 date matching targetDow (2026-11-01 is Sunday = 0)
    const targetDayOfMonth = 1 + (targetDow === 0 ? 7 : targetDow);
    const planDate = `2026-11-${String(targetDayOfMonth).padStart(2, '0')}`;

    const activeCourse: PlannerCourseInput = {
      courseCode: 'CSC201',
      courseName: 'Fake Algorithms',
      creditValue: 4,
      grade: null,
      percentMark: null,
      earnsCredit: null,
      isWeak: false,
      isResit: false,
      resitStatus: null,
      missingWeeklyHours: 2,
      excluded: false,
      isCarryOver: false,
      isActiveThisYear: true,
    };

    const carryCourse: PlannerCourseInput = {
      courseCode: 'PHY102',
      courseName: 'Fake Optics',
      creditValue: 4,
      grade: 'F',
      percentMark: 25,
      earnsCredit: false,
      isWeak: true,
      isResit: true,
      resitStatus: 'pending',
      missingWeeklyHours: 0,
      excluded: false,
      isCarryOver: true,
      isActiveThisYear: false,
      weeklyCarryOverSessions: 0,
    };

    const planWithCarry = generateDailyStudyPlan({
      settings: BASE_SETTINGS,
      checkin: {
        planDate,
        dayType: 'free_day',
        isSchoolDay: false,
        returnTime: null,
        energy: 'ok',
        heavyDay: false,
      },
      courses: [activeCourse, carryCourse],
      deadlines: [],
      dismissalStats: [],
    });

    const carryBlocks = planWithCarry.items.filter(
      (i) => i.itemType === 'study' && i.courseCode === 'PHY102',
    );
    const activeBlocks = planWithCarry.items.filter(
      (i) => i.itemType === 'study' && i.courseCode === 'CSC201',
    );
    assert.ok(activeBlocks.length >= 1);
    assert.ok(carryBlocks.length <= 1, 'at most 1 light carry-over block per day');
    if (carryBlocks.length === 1) {
      assert.ok(carryBlocks[0].durationMinutes <= CARRY_OVER_LIGHT_BLOCK_MAX_MINUTES);
      assert.equal(carryBlocks[0].topicSource, 'carry_over');
    }

    // Once 2 sessions are logged this week, carry-over is omitted entirely
    const planCapped = generateDailyStudyPlan({
      settings: BASE_SETTINGS,
      checkin: {
        planDate,
        dayType: 'free_day',
        isSchoolDay: false,
        returnTime: null,
        energy: 'ok',
        heavyDay: false,
      },
      courses: [activeCourse, { ...carryCourse, weeklyCarryOverSessions: 2 }],
      deadlines: [],
      dismissalStats: [],
    });
    const cappedCarryBlocks = planCapped.items.filter(
      (i) => i.itemType === 'study' && i.courseCode === 'PHY102',
    );
    assert.equal(cappedCarryBlocks.length, 0);
  });
});
