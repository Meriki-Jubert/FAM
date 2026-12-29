import type pg from 'pg';
import {
  doualaLocalMidnightUtcMs,
  FOCUS_TIMEZONE,
  getDoualaWeekBounds,
} from '../focus/doualaTime.js';
import { reconcileRunningSessions } from '../focus/focus.service.js';
import { reconcileTimerState, type FocusSessionStateInput } from '../focus/timerEngine.js';
import { getStudentGpaReport } from '../gpa/gpa.service.js';
import {
  normalizeSelectableYear,
  resolveYearDateBounds,
} from '../academics/academicYearScope.js';
import {
  computeStudentStreak,
  computeStudentXp,
  computeWeeklyChampionStandings,
  evaluateStudentBadges,
  getWeekEndKeyForStartKey,
  getWeekStartKeyForUtcMs,
  rankBoardEntries,
  type ChampionStanding,
  type LeagueBadgeDTO,
  type LeagueBoardEntry,
  type LeagueSessionInput,
  type LeagueSessionSegmentInput,
} from './leagueEngine.js';

export interface FamilyGoalDTO {
  weeklyHoursTarget: number;
  rewardText: string;
  currentWeekHours: number;
  progressPercent: number;
  remainingHours: number;
  achieved: boolean;
  updatedAt: string | null;
}

export interface PastChampionDTO {
  weekStart: string;
  weekEnd: string;
  weekLabel: string;
  winnerStudentIds: string[];
  winnerNames: string[];
  totalScore: number;
  isTie: boolean;
  breakdown: Record<string, unknown>;
  finalizedAt: string;
}

export interface StudentLeagueProfileDTO {
  studentId: string;
  displayName: string;
  username: string;
  totalXp: number;
  weekXp: number;
  todayXp: number;
  weekHours: number;
  weeklyTargetHours: number;
  goalPercent: number;
  currentStreak: number;
  longestStreak: number;
  weekStreakDays: number;
  todayQualified: boolean;
  todayMinutes: number;
  freezeAvailableThisWeek: boolean;
  freezeUsedDateThisWeek: string | null;
  badges: LeagueBadgeDTO[];
}

export interface FamilyLeagueDTO {
  timezone: string;
  weekLabel: string;
  weekStart: string;
  weekEnd: string;
  serverNow: string;
  studentCount: number;
  familyGoal: FamilyGoalDTO;
  boards: {
    studyHours: LeagueBoardEntry[];
    gpa: LeagueBoardEntry[];
    mostImproved: LeagueBoardEntry[];
    streaks: LeagueBoardEntry[];
    goalCrusher: LeagueBoardEntry[];
  };
  championStandings: ChampionStanding[];
  pastChampions: PastChampionDTO[];
  profiles: StudentLeagueProfileDTO[];
}

interface StudentRow {
  id: string;
  username: string;
  display_name: string;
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

interface SegmentDbRow {
  session_id: string;
  started_at: Date;
  ended_at: Date | null;
}

function sessionRowToLeagueInput(
  row: SessionDbRow,
  nowMs: number,
  rawSegments?: SegmentDbRow[],
): LeagueSessionInput {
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
  const rec = reconcileTimerState(input, nowMs);
  const openCapMs =
    rec.status === 'running'
      ? nowMs
      : (rec.endedAtMs ?? rec.pausedAtMs ?? (row.last_resumed_at ? row.last_resumed_at.getTime() : nowMs));

  const segments: LeagueSessionSegmentInput[] | undefined =
    rawSegments && rawSegments.length > 0
      ? rawSegments.map((seg) => ({
          startedAtMs: seg.started_at.getTime(),
          endedAtMs: seg.ended_at ? seg.ended_at.getTime() : openCapMs,
        }))
      : undefined;

  return {
    studentId: row.student_id,
    startedAtMs: row.started_at.getTime(),
    endedAtMs: rec.endedAtMs,
    countedSeconds: rec.liveElapsedSeconds,
    segments,
  };
}

function formatHoursShort(hours: number): string {
  const r = Math.round(hours * 10) / 10;
  return `${r.toFixed(r % 1 === 0 ? 0 : 1)}h`;
}

function parseWeekStartUtcMs(weekStartKey: string): number {
  const [y, m, d] = weekStartKey.split('-').map((v) => Number.parseInt(v, 10));
  return doualaLocalMidnightUtcMs(y, m, d);
}

/**
 * Automatically locks in winners for any completed Monday-Sunday Africa/Douala week
 * that has focus activity and has not yet been recorded in league_weekly_champions.
 */
export async function finalizePastWeeklyChampions(
  pool: pg.Pool,
  nowMs: number = Date.now(),
): Promise<number> {
  const currentWeekStartKey = getWeekStartKeyForUtcMs(nowMs);

  const [studentsRes, sessionsRes, goalsRes, existingRes] = await Promise.all([
    pool.query<StudentRow>(
      `SELECT id, username, display_name
       FROM users
       WHERE role = 'student' AND is_active = TRUE
       ORDER BY display_name ASC`,
    ),
    pool.query<SessionDbRow>(
      `SELECT id, student_id, course_code, course_name, credit_value, source, status,
              started_at, last_resumed_at, accumulated_seconds, last_checkin_at,
              checkin_prompted_at, pause_reason, ended_at, end_reason, duration_seconds
       FROM focus_sessions
       WHERE deleted_at IS NULL`,
    ),
    pool.query<{ student_id: string; weekly_target_minutes: number }>(
      `SELECT student_id, weekly_target_minutes FROM focus_goals`,
    ),
    pool.query<{ week_start: string }>(`SELECT week_start FROM league_weekly_champions`),
  ]);

  if (studentsRes.rows.length === 0 || sessionsRes.rows.length === 0) return 0;

  const existingWeeks = new Set(existingRes.rows.map((r) => r.week_start));
  const targetMinutesByStudent = new Map(
    goalsRes.rows.map((g) => [g.student_id, g.weekly_target_minutes]),
  );

  const sessionsByStudent = new Map<string, LeagueSessionInput[]>();
  const pastWeeks = new Set<string>();

  for (const row of sessionsRes.rows) {
    const li = sessionRowToLeagueInput(row, nowMs);
    if (li.countedSeconds <= 0) continue;
    const wk = getWeekStartKeyForUtcMs(li.startedAtMs);
    if (wk < currentWeekStartKey && !existingWeeks.has(wk)) {
      pastWeeks.add(wk);
    }
    const list = sessionsByStudent.get(row.student_id) ?? [];
    list.push(li);
    sessionsByStudent.set(row.student_id, list);
  }

  if (pastWeeks.size === 0) return 0;

  let finalizedCount = 0;
  for (const weekStart of Array.from(pastWeeks).sort()) {
    const weekStartMs = parseWeekStartUtcMs(weekStart);
    const weekEndMs = weekStartMs + 7 * 24 * 60 * 60 * 1000;
    const weekEnd = getWeekEndKeyForStartKey(weekStart);
    const weekLabel = `${weekStart} to ${weekEnd}`;

    const standingsInput = studentsRes.rows.map((stu) => {
      const stuSessions = sessionsByStudent.get(stu.id) ?? [];
      const xp = computeStudentXp(stuSessions, weekEndMs - 1000, weekStart);
      const streak = computeStudentStreak(xp.dailySecondsByDate, weekEndMs - 1000, weekStart);
      let weekSeconds = 0;
      for (const s of stuSessions) {
        if (s.startedAtMs >= weekStartMs && s.startedAtMs < weekEndMs) {
          weekSeconds += s.countedSeconds;
        }
      }
      const targetMin = targetMinutesByStudent.get(stu.id) ?? 600;
      const goalPct = targetMin > 0 ? (weekSeconds / 60 / targetMin) * 100 : 0;

      return {
        studentId: stu.id,
        displayName: stu.display_name,
        username: stu.username,
        weekXp: xp.weekXp,
        goalPct,
        weekStreakDays: streak.weekStreakDays,
      };
    });

    const standings = computeWeeklyChampionStandings(standingsInput);
    const top = standings[0];
    if (!top || top.totalScore <= 0) continue;

    const winners = standings.filter((s) => s.rank === 1);
    const insertRes = await pool.query(
      `INSERT INTO league_weekly_champions (
         week_start, week_end, week_label, winner_student_ids, winner_names,
         total_score, is_tie, breakdown, finalized_at
       ) VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8::jsonb, NOW())
       ON CONFLICT (week_start) DO NOTHING`,
      [
        weekStart,
        weekEnd,
        weekLabel,
        JSON.stringify(winners.map((w) => w.studentId)),
        JSON.stringify(winners.map((w) => w.displayName)),
        top.totalScore,
        winners.length > 1,
        JSON.stringify({
          maths: winners[0].maths,
          standings: standings.slice(0, 10).map((s) => ({
            studentId: s.studentId,
            displayName: s.displayName,
            totalScore: s.totalScore,
            weekXp: s.weekXp,
            goalPct: s.goalPct,
            weekStreakDays: s.weekStreakDays,
            maths: s.maths,
          })),
        }),
      ],
    );
    if ((insertRes.rowCount ?? 0) > 0) finalizedCount += 1;
  }

  return finalizedCount;
}

export async function getFamilyGoal(pool: pg.Pool): Promise<{
  weeklyHoursTarget: number;
  rewardText: string;
  updatedAt: string | null;
}> {
  const res = await pool.query<{
    weekly_hours_target: string;
    reward_text: string;
    updated_at: Date;
  }>(
    `SELECT weekly_hours_target, reward_text, updated_at
     FROM league_family_goal
     WHERE id = 1`,
  );
  if (res.rows.length === 0) {
    return {
      weeklyHoursTarget: 25,
      rewardText: 'Family movie & treat night',
      updatedAt: null,
    };
  }
  return {
    weeklyHoursTarget: Number(res.rows[0].weekly_hours_target),
    rewardText: res.rows[0].reward_text,
    updatedAt: res.rows[0].updated_at.toISOString(),
  };
}

export async function updateFamilyGoal(
  pool: pg.Pool,
  input: { weeklyHoursTarget: number; rewardText: string },
  updatedBy: string,
): Promise<{ weeklyHoursTarget: number; rewardText: string; updatedAt: string }> {
  const res = await pool.query<{
    weekly_hours_target: string;
    reward_text: string;
    updated_at: Date;
  }>(
    `INSERT INTO league_family_goal (id, weekly_hours_target, reward_text, updated_by, updated_at)
     VALUES (1, $1, $2, $3, NOW())
     ON CONFLICT (id)
     DO UPDATE SET weekly_hours_target = EXCLUDED.weekly_hours_target,
                   reward_text = EXCLUDED.reward_text,
                   updated_by = EXCLUDED.updated_by,
                   updated_at = NOW()
     RETURNING weekly_hours_target, reward_text, updated_at`,
    [input.weeklyHoursTarget, input.rewardText.trim(), updatedBy],
  );
  return {
    weeklyHoursTarget: Number(res.rows[0].weekly_hours_target),
    rewardText: res.rows[0].reward_text,
    updatedAt: res.rows[0].updated_at.toISOString(),
  };
}

export async function getFamilyLeague(
  pool: pg.Pool,
  nowMs: number = Date.now(),
  rawViewYear?: string | null,
): Promise<FamilyLeagueDTO> {
  const normViewYear = normalizeSelectableYear(rawViewYear);
  const yearBounds = normViewYear ? resolveYearDateBounds(normViewYear) : null;
  const isHistoricalSlice = Boolean(yearBounds && nowMs > yearBounds.endMs);

  if (!isHistoricalSlice) {
    await reconcileRunningSessions(pool, undefined, nowMs);
    await finalizePastWeeklyChampions(pool, nowMs).catch((err) => {
      console.error('Weekly champion finalization error:', err instanceof Error ? err.message : String(err));
    });
  }

  const [studentsRes, sessionsRes, segmentsRes, goalsRes, familyGoalRaw, pastRes] = await Promise.all([
    pool.query<StudentRow>(
      `SELECT id, username, display_name
       FROM users
       WHERE role = 'student' AND is_active = TRUE
       ORDER BY display_name ASC`,
    ),
    yearBounds
      ? pool.query<SessionDbRow>(
          `SELECT id, student_id, course_code, course_name, credit_value, source, status,
                  started_at, last_resumed_at, accumulated_seconds, last_checkin_at,
                  checkin_prompted_at, pause_reason, ended_at, end_reason, duration_seconds
           FROM focus_sessions
           WHERE deleted_at IS NULL
             AND started_at >= $1
             AND started_at <= $2`,
          [new Date(yearBounds.startMs), new Date(yearBounds.endMs)],
        )
      : pool.query<SessionDbRow>(
          `SELECT id, student_id, course_code, course_name, credit_value, source, status,
                  started_at, last_resumed_at, accumulated_seconds, last_checkin_at,
                  checkin_prompted_at, pause_reason, ended_at, end_reason, duration_seconds
           FROM focus_sessions
           WHERE deleted_at IS NULL`,
        ),
    yearBounds
      ? pool.query<SegmentDbRow>(
          `SELECT seg.session_id, seg.started_at, seg.ended_at
           FROM focus_session_segments seg
           JOIN focus_sessions s ON s.id = seg.session_id
           WHERE s.deleted_at IS NULL
             AND s.started_at >= $1
             AND s.started_at <= $2
           ORDER BY seg.started_at ASC`,
          [new Date(yearBounds.startMs), new Date(yearBounds.endMs)],
        )
      : pool.query<SegmentDbRow>(
          `SELECT seg.session_id, seg.started_at, seg.ended_at
           FROM focus_session_segments seg
           JOIN focus_sessions s ON s.id = seg.session_id
           WHERE s.deleted_at IS NULL
           ORDER BY seg.started_at ASC`,
        ),
    pool.query<{ student_id: string; weekly_target_minutes: number }>(
      `SELECT student_id, weekly_target_minutes FROM focus_goals`,
    ),
    getFamilyGoal(pool),
    yearBounds
      ? pool.query<{
          week_start: string;
          week_end: string;
          week_label: string;
          winner_student_ids: string[];
          winner_names: string[];
          total_score: string;
          is_tie: boolean;
          breakdown: Record<string, unknown>;
          finalized_at: Date;
        }>(
          `SELECT week_start, week_end, week_label, winner_student_ids, winner_names,
                  total_score, is_tie, breakdown, finalized_at
           FROM league_weekly_champions
           WHERE week_start >= $1 AND week_end <= $2
           ORDER BY week_start DESC
           LIMIT 24`,
          [yearBounds.startDateKey, yearBounds.endDateKey],
        )
      : pool.query<{
          week_start: string;
          week_end: string;
          week_label: string;
          winner_student_ids: string[];
          winner_names: string[];
          total_score: string;
          is_tie: boolean;
          breakdown: Record<string, unknown>;
          finalized_at: Date;
        }>(
          `SELECT week_start, week_end, week_label, winner_student_ids, winner_names,
                  total_score, is_tie, breakdown, finalized_at
           FROM league_weekly_champions
           ORDER BY week_start DESC
           LIMIT 24`,
        ),
  ]);

  let effectiveNowMs = nowMs;
  if (isHistoricalSlice && yearBounds) {
    let latestSessionMs = 0;
    for (const row of sessionsRes.rows) {
      const ms = (row.ended_at ?? row.started_at).getTime();
      if (ms > latestSessionMs) latestSessionMs = ms;
    }
    effectiveNowMs = latestSessionMs > 0 ? Math.min(latestSessionMs, yearBounds.endMs) : yearBounds.endMs;
  }

  const weekBounds = getDoualaWeekBounds(effectiveNowMs);
  const weekStart = weekBounds.label.slice(0, 10);
  const weekEnd = getWeekEndKeyForStartKey(weekStart);

  const targetMinutesByStudent = new Map(
    goalsRes.rows.map((g) => [g.student_id, g.weekly_target_minutes]),
  );

  const segmentsBySession = new Map<string, SegmentDbRow[]>();
  for (const seg of segmentsRes.rows) {
    const list = segmentsBySession.get(seg.session_id) ?? [];
    list.push(seg);
    segmentsBySession.set(seg.session_id, list);
  }

  const sessionsByStudent = new Map<string, LeagueSessionInput[]>();
  for (const row of sessionsRes.rows) {
    const li = sessionRowToLeagueInput(row, effectiveNowMs, segmentsBySession.get(row.id));
    const list = sessionsByStudent.get(row.student_id) ?? [];
    list.push(li);
    sessionsByStudent.set(row.student_id, list);
  }

  // Strictly active students only
  const students = studentsRes.rows;
  const gpaReports = await Promise.all(
    students.map((s) =>
      getStudentGpaReport(pool, s.id, {
        maxAcademicYear: normViewYear ?? undefined,
      }).catch(() => null),
    ),
  );

  const studyHoursRows: Array<{
    studentId: string;
    displayName: string;
    username: string;
    value: number;
    displayValue: string;
    detail?: string | null;
  }> = [];
  const gpaRows: typeof studyHoursRows = [];
  const improvedRows: typeof studyHoursRows = [];
  const streakRows: typeof studyHoursRows = [];
  const goalCrusherRows: typeof studyHoursRows = [];
  const championInputs: Array<{
    studentId: string;
    displayName: string;
    username: string;
    weekXp: number;
    goalPct: number;
    weekStreakDays: number;
  }> = [];
  const profiles: StudentLeagueProfileDTO[] = [];

  let totalFamilyWeekSeconds = 0;

  for (let i = 0; i < students.length; i += 1) {
    const stu = students[i];
    const stuSessions = sessionsByStudent.get(stu.id) ?? [];
    const xp = computeStudentXp(stuSessions, effectiveNowMs, weekStart);
    const streak = computeStudentStreak(xp.dailySecondsByDate, effectiveNowMs, weekStart);

    let weekSeconds = 0;
    for (const s of stuSessions) {
      if (s.startedAtMs >= weekBounds.startMs && s.startedAtMs < weekBounds.endMs) {
        weekSeconds += s.countedSeconds;
      }
    }
    totalFamilyWeekSeconds += weekSeconds;

    const weekHours = Math.round((weekSeconds / 3600) * 100) / 100;
    const weeklyTargetMin = targetMinutesByStudent.get(stu.id) ?? 600;
    const weeklyTargetHours = Math.round((weeklyTargetMin / 60) * 100) / 100;
    const goalPercent = weeklyTargetMin > 0 ? Math.round(((weekSeconds / 60) / weeklyTargetMin) * 1000) / 10 : 0;

    // Verified GPA & Most Improved & Passed Resits
    const gpaReport = gpaReports[i];
    let passedResitCount = 0;
    let bestGpaPct: { pct: number; detail: string } | null = null;
    let bestImproved: { deltaPct: number; detail: string } | null = null;

    if (gpaReport) {
      const passedResitCodes = new Set<string>();
      for (const rep of gpaReport.reports) {
        for (const r of rep.resits) {
          if (r.effectiveStatus === 'passed') passedResitCodes.add(r.courseCode);
        }
        if (rep.cumulativeGpa !== null && rep.maxGpa !== null && rep.maxGpa > 0) {
          const pct = Math.round((rep.cumulativeGpa / rep.maxGpa) * 1000) / 10;
          const detail = `${rep.cumulativeGpa.toFixed(2)} / ${rep.maxGpa} (${rep.scale.name})`;
          if (!bestGpaPct || pct > bestGpaPct.pct) {
            bestGpaPct = { pct, detail };
          }
          // Most improved vs own previous verified semester
          const validSemesters = rep.semesters.filter((sem) => sem.gpa !== null);
          if (validSemesters.length >= 2) {
            const prevSem = validSemesters[validSemesters.length - 2];
            const latestSem = validSemesters[validSemesters.length - 1];
            const prevPct = (prevSem.gpa! / rep.maxGpa) * 100;
            const latestPct = (latestSem.gpa! / rep.maxGpa) * 100;
            const deltaPct = Math.round((latestPct - prevPct) * 10) / 10;
            const detailImp = `${prevPct.toFixed(1)}% → ${latestPct.toFixed(1)}% (${latestSem.label})`;
            if (!bestImproved || deltaPct > bestImproved.deltaPct) {
              bestImproved = { deltaPct, detail: detailImp };
            }
          }
        }
      }
      passedResitCount = passedResitCodes.size;
    }

    const badges = evaluateStudentBadges({
      sessions: stuSessions,
      weekStartMs: weekBounds.startMs,
      weekEndMs: weekBounds.endMs,
      weekStartKey: weekStart,
      nowMs: effectiveNowMs,
      longestStreak: streak.longestStreak,
      currentStreak: streak.currentStreak,
      passedResitCount,
      goalPercent,
    });

    profiles.push({
      studentId: stu.id,
      displayName: stu.display_name,
      username: stu.username,
      totalXp: xp.totalXp,
      weekXp: xp.weekXp,
      todayXp: xp.todayXp,
      weekHours,
      weeklyTargetHours,
      goalPercent,
      currentStreak: streak.currentStreak,
      longestStreak: streak.longestStreak,
      weekStreakDays: streak.weekStreakDays,
      todayQualified: streak.todayQualified,
      todayMinutes: streak.todayMinutes,
      freezeAvailableThisWeek: streak.freezeAvailableThisWeek,
      freezeUsedDateThisWeek: streak.freezeUsedDateThisWeek,
      badges,
    });

    championInputs.push({
      studentId: stu.id,
      displayName: stu.display_name,
      username: stu.username,
      weekXp: xp.weekXp,
      goalPct: goalPercent,
      weekStreakDays: streak.weekStreakDays,
    });

    if (weekSeconds > 0) {
      studyHoursRows.push({
        studentId: stu.id,
        displayName: stu.display_name,
        username: stu.username,
        value: weekHours,
        displayValue: formatHoursShort(weekHours),
        detail: `${xp.weekXp} XP this week`,
      });
      goalCrusherRows.push({
        studentId: stu.id,
        displayName: stu.display_name,
        username: stu.username,
        value: goalPercent,
        displayValue: `${goalPercent.toFixed(1)}%`,
        detail: `${formatHoursShort(weekHours)} / ${formatHoursShort(weeklyTargetHours)}`,
      });
    }

    if (streak.currentStreak > 0) {
      streakRows.push({
        studentId: stu.id,
        displayName: stu.display_name,
        username: stu.username,
        value: streak.currentStreak,
        displayValue: `${streak.currentStreak} day${streak.currentStreak === 1 ? '' : 's'}`,
        detail: streak.freezeUsedDateThisWeek
          ? 'Weekly freeze used'
          : streak.freezeAvailableThisWeek
            ? '1 freeze ready'
            : `Best: ${streak.longestStreak}d`,
      });
    }

    if (bestGpaPct) {
      gpaRows.push({
        studentId: stu.id,
        displayName: stu.display_name,
        username: stu.username,
        value: bestGpaPct.pct,
        displayValue: `${bestGpaPct.pct.toFixed(1)}%`,
        detail: bestGpaPct.detail,
      });
    }

    if (bestImproved) {
      improvedRows.push({
        studentId: stu.id,
        displayName: stu.display_name,
        username: stu.username,
        value: bestImproved.deltaPct,
        displayValue: `${bestImproved.deltaPct >= 0 ? '+' : ''}${bestImproved.deltaPct.toFixed(1)}%`,
        detail: bestImproved.detail,
      });
    }
  }

  const currentWeekHours = Math.round((totalFamilyWeekSeconds / 3600) * 100) / 100;
  const familyProgressPct =
    familyGoalRaw.weeklyHoursTarget > 0
      ? Math.min(100, Math.round((currentWeekHours / familyGoalRaw.weeklyHoursTarget) * 1000) / 10)
      : 0;
  const remainingHours = Math.max(
    0,
    Math.round((familyGoalRaw.weeklyHoursTarget - currentWeekHours) * 100) / 100,
  );

  const familyGoal: FamilyGoalDTO = {
    weeklyHoursTarget: familyGoalRaw.weeklyHoursTarget,
    rewardText: familyGoalRaw.rewardText,
    currentWeekHours,
    progressPercent: familyProgressPct,
    remainingHours,
    achieved: currentWeekHours >= familyGoalRaw.weeklyHoursTarget,
    updatedAt: familyGoalRaw.updatedAt,
  };

  const hasChampionActivity = championInputs.some(
    (c) => c.weekXp > 0 || c.goalPct > 0 || c.weekStreakDays > 0,
  );

  return {
    timezone: FOCUS_TIMEZONE,
    weekLabel: weekBounds.label,
    weekStart,
    weekEnd,
    serverNow: new Date(nowMs).toISOString(),
    studentCount: students.length,
    familyGoal,
    boards: {
      studyHours: rankBoardEntries(studyHoursRows, (d) => formatHoursShort(d)),
      gpa: rankBoardEntries(gpaRows, (d) => `${d.toFixed(1)}%`),
      mostImproved: rankBoardEntries(improvedRows, (d) => `${d.toFixed(1)}%`),
      streaks: rankBoardEntries(streakRows, (d) => `${Math.ceil(d)} day${Math.ceil(d) === 1 ? '' : 's'}`),
      goalCrusher: rankBoardEntries(goalCrusherRows, (d) => `${d.toFixed(1)}%`),
    },
    championStandings: hasChampionActivity ? computeWeeklyChampionStandings(championInputs) : [],
    pastChampions: pastRes.rows.map((r) => ({
      weekStart: r.week_start,
      weekEnd: r.week_end,
      weekLabel: r.week_label,
      winnerStudentIds: Array.isArray(r.winner_student_ids) ? r.winner_student_ids : [],
      winnerNames: Array.isArray(r.winner_names) ? r.winner_names : [],
      totalScore: Number(r.total_score),
      isTie: r.is_tie,
      breakdown: r.breakdown ?? {},
      finalizedAt: r.finalized_at.toISOString(),
    })),
    profiles,
  };
}
