import type pg from 'pg';
import { getDoualaWeekBounds } from '../focus/doualaTime.js';
import {
  getFocusGoals,
  getStudentLiveStatuses,
  reconcileRunningSessions,
  type StudentLiveStatus,
} from '../focus/focus.service.js';
import { reconcileTimerState, type FocusSessionStateInput } from '../focus/timerEngine.js';
import { getStudentGpaReport } from '../gpa/gpa.service.js';
import {
  getYearScopedAcademicProfile,
  resolveYearDateBounds,
} from '../academics/academicYearScope.js';
import { computeStudentStreak, computeStudentXp, getWeekStartKeyForUtcMs } from '../league/leagueEngine.js';
import type { StudentSummary } from '../users/users.service.js';

export interface ParentChildDashboardCard {
  studentId: string;
  username: string;
  displayName: string;
  relationship: string | null;
  isActive: boolean;
  lastLoginAt: string | null;
  academicYear: string;
  programLevel: string | null;
  department: string | null;
  isPastYearView: boolean;
  gpa: {
    hasVerifiedGpa: boolean;
    latestGpa: number | null;
    maxGpa: number | null;
    scaleName: string | null;
    gpaPct: number | null;
    latestSemesterLabel: string | null;
    previousSemesterLabel: string | null;
    trend: 'up' | 'down' | 'flat' | 'none';
    deltaGpa: number | null;
    deltaPct: number | null;
    unverifiedResultCount: number;
  };
  study: {
    weekHours: number;
    weeklyTargetHours: number;
    goalPercent: number;
    weekLabel: string;
  };
  streak: {
    currentStreak: number;
    longestStreak: number;
    freezeAvailableThisWeek: boolean;
    todayQualified: boolean;
  };
  weakCourses: Array<{
    courseCode: string;
    courseName: string;
    grade: string;
    reasons: string[];
  }>;
  liveStatus: StudentLiveStatus;
}

interface SessionDbRow {
  id: string;
  student_id: string;
  course_code: string;
  course_name: string;
  credit_value: string;
  source: 'result' | 'custom';
  status: 'running' | 'paused' | 'completed';
  started_at: Date;
  last_resumed_at: Date | null;
  accumulated_seconds: number;
  last_checkin_at: Date | null;
  checkin_prompted_at: Date | null;
  pause_reason: 'manual' | 'checkin_timeout' | null;
  ended_at: Date | null;
  end_reason: 'manual' | 'auto_3h' | null;
  duration_seconds: number;
}

export async function buildParentChildDashboardCards(
  pool: pg.Pool,
  linkedStudents: StudentSummary[],
  nowMs: number = Date.now(),
  rawViewYear?: string | null,
): Promise<ParentChildDashboardCard[]> {
  if (linkedStudents.length === 0) return [];

  const studentIds = linkedStudents.map((s) => s.id);
  const weekBounds = getDoualaWeekBounds(nowMs);
  const weekStartKey = getWeekStartKeyForUtcMs(nowMs);

  const scopedProfiles = await Promise.all(
    linkedStudents.map((s) => getYearScopedAcademicProfile(pool, s.id, rawViewYear, nowMs)),
  );
  const scopedById = new Map(linkedStudents.map((s, idx) => [s.id, scopedProfiles[idx]]));
  const anyCurrentView = scopedProfiles.some((sp) => !sp.isPastYearView);

  if (anyCurrentView) {
    for (const id of studentIds) {
      await reconcileRunningSessions(pool, id, nowMs);
    }
  }

  const [sessionsRes, liveStatuses] = await Promise.all([
    pool.query<SessionDbRow>(
      `SELECT id, student_id, course_code, course_name, credit_value, source, status,
              started_at, last_resumed_at, accumulated_seconds, last_checkin_at,
              checkin_prompted_at, pause_reason, ended_at, end_reason, duration_seconds
       FROM focus_sessions
       WHERE student_id = ANY($1::uuid[]) AND deleted_at IS NULL`,
      [studentIds],
    ),
    getStudentLiveStatuses(
      pool,
      linkedStudents.map((s) => ({
        id: s.id,
        displayName: s.displayName,
        username: s.username,
      })),
      nowMs,
    ),
  ]);

  const liveById = new Map(liveStatuses.map((ls) => [ls.studentId, ls]));
  const sessionsByStudent = new Map<string, SessionDbRow[]>();
  for (const row of sessionsRes.rows) {
    const list = sessionsByStudent.get(row.student_id) ?? [];
    list.push(row);
    sessionsByStudent.set(row.student_id, list);
  }

  const cards = await Promise.all(
    linkedStudents.map(async (student): Promise<ParentChildDashboardCard> => {
      const scoped = scopedById.get(student.id)!;
      const [gpaReport, goals] = await Promise.all([
        getStudentGpaReport(pool, student.id, {
          maxAcademicYear: scoped.isPastYearView ? scoped.viewYear : undefined,
        }).catch(() => null),
        getFocusGoals(pool, student.id),
      ]);

      // Compute latest verified GPA + trend across previous verified semester
      let hasVerifiedGpa = false;
      let latestGpa: number | null = null;
      let maxGpa: number | null = null;
      let scaleName: string | null = null;
      let gpaPct: number | null = null;
      let latestSemesterLabel: string | null = null;
      let previousSemesterLabel: string | null = null;
      let trend: ParentChildDashboardCard['gpa']['trend'] = 'none';
      let deltaGpa: number | null = null;
      let deltaPct: number | null = null;
      const weakCourses: ParentChildDashboardCard['weakCourses'] = [];

      if (gpaReport) {
        for (const rep of gpaReport.reports) {
          for (const wc of rep.weakCourses) {
            if (weakCourses.length < 4 && !weakCourses.some((x) => x.courseCode === wc.courseCode)) {
              weakCourses.push({
                courseCode: wc.courseCode,
                courseName: wc.courseName,
                grade: wc.grade,
                reasons: wc.reasons,
              });
            }
          }
          if (!hasVerifiedGpa && rep.cumulativeGpa !== null && rep.maxGpa !== null && rep.maxGpa > 0) {
            hasVerifiedGpa = true;
            maxGpa = rep.maxGpa;
            scaleName = rep.scale.name;
            const validSems = rep.semesters.filter((s) => s.gpa !== null);
            const latestSem = validSems[validSems.length - 1];
            latestGpa = latestSem?.gpa ?? rep.cumulativeGpa;
            latestSemesterLabel = latestSem?.label ?? null;
            gpaPct = Math.round((latestGpa / rep.maxGpa) * 1000) / 10;

            if (validSems.length >= 2) {
              const prevSem = validSems[validSems.length - 2];
              previousSemesterLabel = prevSem.label;
              deltaGpa = Math.round((latestGpa - prevSem.gpa!) * 100) / 100;
              deltaPct = Math.round(((latestGpa - prevSem.gpa!) / rep.maxGpa) * 1000) / 10;
              if (deltaGpa > 0.01) trend = 'up';
              else if (deltaGpa < -0.01) trend = 'down';
              else trend = 'flat';
            }
          }
        }
      }

      // Compute weekly hours & streak (scoped to year bounds when viewing a past year)
      const yearBounds = scoped.isPastYearView ? resolveYearDateBounds(scoped.viewYear) : null;
      const stuRows = (sessionsByStudent.get(student.id) ?? []).filter((row) => {
        if (!yearBounds) return true;
        const ms = row.started_at.getTime();
        return ms >= yearBounds.startMs && ms <= yearBounds.endMs;
      });
      const cardNowMs = yearBounds ? Math.min(nowMs, yearBounds.endMs) : nowMs;
      const cardWeekBounds = yearBounds ? getDoualaWeekBounds(cardNowMs) : weekBounds;
      const cardWeekStartKey = yearBounds ? getWeekStartKeyForUtcMs(cardNowMs) : weekStartKey;

      const leagueInputs = stuRows.map((row) => {
        const input: FocusSessionStateInput = {
          id: row.id,
          studentId: row.student_id,
          courseCode: row.course_code,
          courseName: row.course_name,
          creditValue: Number(row.credit_value),
          source: row.source,
          status: row.status,
          startedAtMs: row.started_at.getTime(),
          lastResumedAtMs: row.last_resumed_at ? row.last_resumed_at.getTime() : null,
          accumulatedSeconds: row.accumulated_seconds,
          lastCheckinAtMs: row.last_checkin_at ? row.last_checkin_at.getTime() : null,
          checkinPromptedAtMs: row.checkin_prompted_at ? row.checkin_prompted_at.getTime() : null,
          pauseReason: row.pause_reason,
          endedAtMs: row.ended_at ? row.ended_at.getTime() : null,
          endReason: row.end_reason,
          durationSeconds: row.duration_seconds,
        };
        const rec = reconcileTimerState(input, cardNowMs);
        return {
          studentId: row.student_id,
          startedAtMs: row.started_at.getTime(),
          endedAtMs: rec.endedAtMs,
          countedSeconds: rec.liveElapsedSeconds,
        };
      });

      const xp = computeStudentXp(leagueInputs, cardNowMs, cardWeekStartKey);
      const streak = computeStudentStreak(xp.dailySecondsByDate, cardNowMs, cardWeekStartKey);
      let weekSeconds = 0;
      for (const s of leagueInputs) {
        if (s.startedAtMs >= cardWeekBounds.startMs && s.startedAtMs < cardWeekBounds.endMs) {
          weekSeconds += s.countedSeconds;
        }
      }
      const weekHours = Math.round((weekSeconds / 3600) * 100) / 100;
      const weeklyTargetHours = Math.round((goals.weeklyTargetMinutes / 60) * 100) / 100;
      const goalPercent =
        goals.weeklyTargetMinutes > 0
          ? Math.min(999, Math.round(((weekSeconds / 60) / goals.weeklyTargetMinutes) * 1000) / 10)
          : 0;

      const liveStatus = liveById.get(student.id) ?? {
        studentId: student.id,
        displayName: student.displayName,
        username: student.username,
        status: 'idle' as const,
        courseCode: null,
        courseName: null,
        elapsedSeconds: 0,
        checkinPending: false,
        pauseReason: null,
        startedAt: null,
      };

      return {
        studentId: student.id,
        username: student.username,
        displayName: student.displayName,
        relationship: student.relationship ?? null,
        isActive: student.isActive,
        lastLoginAt: student.lastLoginAt,
        academicYear: scoped.viewYear,
        programLevel: scoped.profile.programLevel,
        department: scoped.profile.department,
        isPastYearView: scoped.isPastYearView,
        gpa: {
          hasVerifiedGpa,
          latestGpa,
          maxGpa,
          scaleName,
          gpaPct,
          latestSemesterLabel,
          previousSemesterLabel,
          trend,
          deltaGpa,
          deltaPct,
          unverifiedResultCount: gpaReport?.unverifiedResultCount ?? 0,
        },
        study: {
          weekHours,
          weeklyTargetHours,
          goalPercent,
          weekLabel: weekBounds.label,
        },
        streak: {
          currentStreak: streak.currentStreak,
          longestStreak: streak.longestStreak,
          freezeAvailableThisWeek: streak.freezeAvailableThisWeek,
          todayQualified: streak.todayQualified,
        },
        weakCourses,
        liveStatus,
      };
    }),
  );

  return cards;
}
