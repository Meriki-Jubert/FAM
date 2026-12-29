import crypto from 'node:crypto';
import type pg from 'pg';
import {
  ACADEMIC_OUTLOOK_JSON_SCHEMA,
  ACADEMIC_OUTLOOK_PROMPT_EXAMPLE,
  HOLIDAY_PREP_JSON_SCHEMA,
  HOLIDAY_PREP_PROMPT_EXAMPLE,
  PARENT_BRIEF_JSON_SCHEMA,
  PARENT_BRIEF_PROMPT_EXAMPLE,
  parseAcademicOutlookJson,
  parseHolidayPrepJson,
  parseParentBriefJson,
  type ValidatedAcademicOutlook,
  type ValidatedHolidayPrep,
  type ValidatedParentBrief,
} from '../ai/academicsSchemas.js';
import {
  consumeDailyMessageSlot,
  getEffectiveEnabledProviders,
  hasUserAcknowledgedAiNotice,
  runJsonWithRetryAndFallback,
  type AiEnvConfig,
} from '../ai/aiService.js';
import { redactResultSlipText } from '../ai/redaction.js';
import { formatDoualaDateKey } from '../focus/doualaTime.js';
import { getStudentFocusReport } from '../focus/focus.service.js';
import { getStudentGpaReport } from '../gpa/gpa.service.js';
import { computeStudentStreak } from '../league/leagueEngine.js';
import {
  getStudentAcademicProfile,
  getStudentAttemptHistory,
  listEnrolledCourses,
  type EnrolledCourseDTO,
  type StudentAcademicProfileDTO,
} from './academics.service.js';
import type { CourseAttemptHistoryGroup, EffectiveHolidayState } from './academicsEngine.js';

export type AcademicOutlookScope =
  | 'term_outlook'
  | 'sem2_prep'
  | 'end_of_year_review'
  | 'parent_brief';

export interface ContextSourceItem {
  label: string;
  count: number;
  detail: string;
}

/**
 * Strictly read-only, PII-free unified academic context fed to AI.
 * Never includes: real names, usernames, matricules, passwords, tokens, API keys,
 * tool sandbox storage, other users' data, or (in parent mode) private energy check-ins.
 */
export interface UnifiedAcademicContext {
  mode: 'student' | 'parent';
  profile: {
    institution: string | null;
    faculty: string | null;
    department: string | null;
    programLevel: string | null;
    specialization: string | null;
    academicGoals: string | null;
    academicYear: string | null;
    semester: string | null;
    effectiveHoliday: EffectiveHolidayState;
  };
  enrolledCourses: Array<{
    courseCode: string;
    courseName: string;
    creditValue: number;
    enrollmentType: string;
    caMark: number | null;
    caMaxMark: number;
    riskLevel: string;
    riskReasons: string[];
    isUpcomingPreview: boolean;
  }>;
  gpaSummary: {
    latestGpa: string | null;
    scaleLabel: string | null;
    trend: string | null;
    verifiedResultCount: number;
    weakCourses: string[];
  };
  resitsAndCarryOvers: Array<{
    courseCode: string;
    courseName: string;
    kind: string;
    status: string;
    attemptCount: number;
    latestGrade: string | null;
  }>;
  focusSummary: {
    hoursThisWeek: number;
    weeklyTargetHours: number | null;
    streakDays: number;
    underStudiedCourses: string[];
  };
  quizWeakTopics: Array<{
    courseCode: string;
    topic: string;
    missCount: number;
  }>;
  studyNoteTitles: string[];
  upcomingDeadlines: Array<{
    courseCode: string;
    title: string;
    kind: string;
    dueDate: string;
  }>;
  sourcesSummary: ContextSourceItem[];
}

export interface AcademicOutlookDTO<TPayload = unknown> {
  scope: AcademicOutlookScope;
  payload: TPayload;
  sourcesSummary: ContextSourceItem[];
  usedAi: boolean;
  cached: boolean;
  providerName: string | null;
  providerType: string | null;
  model: string | null;
  usedFallback: boolean;
  generatedAt: string;
  notice: string | null;
}

function sanitizeOptionalFreeText(
  value: string | null,
  knownNames: string[],
  knownUsernames: string[],
): string | null {
  if (!value || !value.trim()) return null;
  return redactResultSlipText(value.trim(), { knownNames, knownUsernames }).redactedText;
}

/**
 * Pure serializer so tests can verify no real names/matricules/check-ins leak into AI prompts.
 */
export function serializeAcademicContextForPrompt(ctx: UnifiedAcademicContext): string {
  const payload = {
    roleView: ctx.mode === 'parent' ? 'parent (Child 1)' : 'student',
    academicProfile: {
      institution: ctx.profile.institution,
      faculty: ctx.profile.faculty,
      department: ctx.profile.department,
      programLevel: ctx.profile.programLevel,
      specialization: ctx.profile.specialization,
      academicGoals: ctx.profile.academicGoals,
      academicYear: ctx.profile.academicYear,
      semester: ctx.profile.semester,
      isHoliday: ctx.profile.effectiveHoliday.isHoliday,
      holidayKind: ctx.profile.effectiveHoliday.holidayKind,
    },
    enrolledCourses: ctx.enrolledCourses,
    gpaSummary: ctx.gpaSummary,
    resitsAndCarryOvers: ctx.resitsAndCarryOvers,
    focusSummary: ctx.focusSummary,
    quizWeakTopics: ctx.quizWeakTopics,
    studyNoteTitles: ctx.studyNoteTitles,
    upcomingDeadlines: ctx.upcomingDeadlines,
  };
  return JSON.stringify(payload, null, 2);
}

export function buildCompactAcademicContextLine(ctx: UnifiedAcademicContext): string {
  const parts: string[] = [];
  if (ctx.profile.department) parts.push(`Department: ${ctx.profile.department}`);
  if (ctx.profile.faculty) parts.push(`Faculty: ${ctx.profile.faculty}`);
  if (ctx.profile.programLevel) parts.push(`Level: ${ctx.profile.programLevel}`);
  if (ctx.profile.specialization) parts.push(`Track: ${ctx.profile.specialization}`);
  if (ctx.profile.academicYear && ctx.profile.semester) {
    parts.push(`Active term: ${ctx.profile.academicYear} ${ctx.profile.semester}`);
  }
  const active = ctx.enrolledCourses.filter((c) => !c.isUpcomingPreview);
  if (active.length > 0) {
    const listed = active
      .slice(0, 10)
      .map((c) => {
        const ca = c.caMark !== null ? ` CA:${c.caMark}/${c.caMaxMark}` : '';
        return `${c.courseCode}(${c.enrollmentType}${ca})`;
      })
      .join(', ');
    parts.push(`Enrolled: ${listed}`);
  }
  const openResits = ctx.resitsAndCarryOvers.filter((r) => r.status !== 'passed');
  if (openResits.length > 0) {
    parts.push(`Open resits/carry-overs: ${openResits.map((r) => r.courseCode).join(', ')}`);
  }
  if (ctx.profile.effectiveHoliday.isHoliday) {
    parts.push(`Mode: ${ctx.profile.effectiveHoliday.label}`);
  }
  return parts.join(' | ');
}

export async function buildAcademicContext(
  pool: pg.Pool,
  studentId: string,
  mode: 'student' | 'parent',
  nowMs: number = Date.now(),
): Promise<UnifiedAcademicContext> {
  const [
    userRes,
    profile,
    enrolledCourses,
    attemptHistory,
    gpaReport,
    focusReport,
    streakSessionsRes,
    weakTopicsRes,
    notesRes,
    deadlinesRes,
  ] = await Promise.all([
    pool.query<{ display_name: string; username: string }>(
      `SELECT display_name, username FROM users WHERE id = $1`,
      [studentId],
    ),
    getStudentAcademicProfile(pool, studentId, nowMs),
    listEnrolledCourses(pool, studentId),
    getStudentAttemptHistory(pool, studentId),
    getStudentGpaReport(pool, studentId),
    getStudentFocusReport(pool, studentId, nowMs),
    pool.query<{ started_at: Date; duration_seconds: number }>(
      `SELECT started_at, duration_seconds
       FROM focus_sessions
       WHERE student_id = $1 AND deleted_at IS NULL AND started_at >= $2`,
      [studentId, new Date(nowMs - 60 * 24 * 60 * 60 * 1000)],
    ),
    pool.query<{ course_code: string; topic: string; miss_count: number }>(
      `SELECT course_code, topic, miss_count
       FROM quiz_weak_topics
       WHERE student_id = $1 AND resolved_at IS NULL AND miss_count > 0
       ORDER BY miss_count DESC, last_missed_at DESC
       LIMIT 12`,
      [studentId],
    ),
    pool.query<{ title: string }>(
      `SELECT title FROM ai_study_notes WHERE student_id = $1 ORDER BY created_at DESC LIMIT 12`,
      [studentId],
    ),
    pool.query<{ course_code: string; title: string; kind: string; due_date: Date | string }>(
      `SELECT course_code, title, kind, due_date
       FROM planner_deadlines
       WHERE student_id = $1 AND is_completed = FALSE
       ORDER BY due_date ASC
       LIMIT 12`,
      [studentId],
    ),
  ]);

  const dailySeconds = new Map<string, number>();
  for (const s of streakSessionsRes.rows) {
    const dk = formatDoualaDateKey(s.started_at.getTime());
    dailySeconds.set(dk, (dailySeconds.get(dk) ?? 0) + (Number(s.duration_seconds) || 0));
  }
  const streak = computeStudentStreak(dailySeconds, nowMs);
  const weekTotalHours = Math.round(((focusReport.report.weekSeconds || 0) / 3600) * 10) / 10;
  const weeklyTargetHours =
    focusReport.goals.weeklyTargetMinutes > 0
      ? Math.round((focusReport.goals.weeklyTargetMinutes / 60) * 10) / 10
      : null;

  const knownNames = userRes.rows[0]?.display_name ? [userRes.rows[0].display_name] : [];
  const knownUsernames = userRes.rows[0]?.username ? [userRes.rows[0].username] : [];

  const primaryReport = gpaReport.reports[0] ?? null;
  const latestSem = primaryReport?.semesters.at(-1) ?? null;
  const weakSet = new Set<string>();
  for (const r of gpaReport.reports) {
    for (const w of r.weakCourses) {
      weakSet.add(w.courseCode);
    }
  }

  const activeTermCourses =
    profile.academicYear && profile.semester
      ? enrolledCourses.filter(
          (c) =>
            c.isUpcomingPreview ||
            (c.academicYear === profile.academicYear && c.semester === profile.semester),
        )
      : enrolledCourses;

  const sourcesSummary: ContextSourceItem[] = [];
  if (profile.department || profile.programLevel) {
    sourcesSummary.push({
      label: 'Academic Profile',
      count: [profile.department, profile.faculty, profile.programLevel, profile.specialization].filter(Boolean).length,
      detail: [profile.department, profile.programLevel].filter(Boolean).join(' · ') || 'Configured',
    });
  }
  const activeCount = activeTermCourses.filter((c) => !c.isUpcomingPreview).length;
  const caCount = activeTermCourses.filter((c) => c.caMark !== null).length;
  if (activeCount > 0) {
    sourcesSummary.push({
      label: 'Enrolled Courses',
      count: activeCount,
      detail: `${activeCount} active course(s), ${caCount} with CA marks`,
    });
  }
  if (gpaReport.verifiedResultCount > 0) {
    sourcesSummary.push({
      label: 'Verified Results',
      count: gpaReport.verifiedResultCount,
      detail: latestSem?.gpa !== null && latestSem?.gpa !== undefined
        ? `Latest GPA ${latestSem.gpa.toFixed(2)}`
        : `${gpaReport.verifiedResultCount} verified semester(s)`,
    });
  }
  const openResits = attemptHistory.filter((a) => !a.isResolved);
  if (openResits.length > 0) {
    sourcesSummary.push({
      label: 'Resits & Carry-Overs',
      count: openResits.length,
      detail: `${openResits.length} unresolved`,
    });
  }
  if (weekTotalHours > 0 || streak.currentStreak > 0) {
    sourcesSummary.push({
      label: 'Focus Activity',
      count: weekTotalHours,
      detail: `${weekTotalHours.toFixed(1)}h this week · ${streak.currentStreak}d streak`,
    });
  }
  if (weakTopicsRes.rows.length > 0) {
    sourcesSummary.push({
      label: 'Quiz Weak Topics',
      count: weakTopicsRes.rows.length,
      detail: `${weakTopicsRes.rows.length} topic(s) to review`,
    });
  }
  if (deadlinesRes.rows.length > 0) {
    sourcesSummary.push({
      label: 'Upcoming Deadlines',
      count: deadlinesRes.rows.length,
      detail: `${deadlinesRes.rows.length} upcoming exam(s)/assignment(s)`,
    });
  }
  if (notesRes.rows.length > 0) {
    sourcesSummary.push({
      label: 'Study Note Titles',
      count: notesRes.rows.length,
      detail: `${notesRes.rows.length} uploaded note title(s)`,
    });
  }

  return {
    mode,
    profile: {
      institution: sanitizeOptionalFreeText(profile.institution, knownNames, knownUsernames),
      faculty: sanitizeOptionalFreeText(profile.faculty, knownNames, knownUsernames),
      department: sanitizeOptionalFreeText(profile.department, knownNames, knownUsernames),
      programLevel: sanitizeOptionalFreeText(profile.programLevel, knownNames, knownUsernames),
      specialization: sanitizeOptionalFreeText(profile.specialization, knownNames, knownUsernames),
      academicGoals:
        mode === 'parent'
          ? null
          : sanitizeOptionalFreeText(profile.academicGoals, knownNames, knownUsernames),
      academicYear: profile.academicYear,
      semester: profile.semester,
      effectiveHoliday: profile.effectiveHoliday,
    },
    enrolledCourses: activeTermCourses.map((c: EnrolledCourseDTO) => ({
      courseCode: c.courseCode,
      courseName: c.courseName,
      creditValue: c.creditValue,
      enrollmentType: c.enrollmentType,
      caMark: c.caMark,
      caMaxMark: c.caMaxMark,
      riskLevel: c.riskLevel,
      riskReasons: c.riskReasons,
      isUpcomingPreview: c.isUpcomingPreview,
    })),
    gpaSummary: {
      latestGpa:
        latestSem?.gpa !== null && latestSem?.gpa !== undefined
          ? latestSem.gpa.toFixed(2)
          : null,
      scaleLabel: primaryReport?.scale.name ?? null,
      trend:
        primaryReport && primaryReport.semesters.length >= 2
          ? (() => {
              const prev = primaryReport.semesters.at(-2)?.gpa;
              const curr = latestSem?.gpa;
              if (prev === null || prev === undefined || curr === null || curr === undefined) return null;
              const diff = curr - prev;
              if (diff > 0.05) return `Up by ${diff.toFixed(2)}`;
              if (diff < -0.05) return `Down by ${Math.abs(diff).toFixed(2)}`;
              return 'Steady';
            })()
          : null,
      verifiedResultCount: gpaReport.verifiedResultCount,
      weakCourses: Array.from(weakSet).slice(0, 10),
    },
    resitsAndCarryOvers: attemptHistory.slice(0, 12).map((a: CourseAttemptHistoryGroup) => ({
      courseCode: a.courseCode,
      courseName: a.courseName,
      kind: a.kind,
      status: a.effectiveStatus,
      attemptCount: a.attemptCount,
      latestGrade: a.latestGrade,
    })),
    focusSummary: {
      hoursThisWeek: weekTotalHours,
      weeklyTargetHours,
      streakDays: streak.currentStreak,
      underStudiedCourses: focusReport.suggestions
        .filter((s) => s.suggestedHours > s.currentWeekHours + 0.5)
        .slice(0, 6)
        .map((s) => `${s.courseCode} (${s.currentWeekHours.toFixed(1)}/${s.suggestedHours.toFixed(1)}h)`),
    },
    quizWeakTopics: weakTopicsRes.rows.map((w) => ({
      courseCode: w.course_code,
      topic: sanitizeOptionalFreeText(w.topic, knownNames, knownUsernames) ?? w.topic,
      missCount: w.miss_count,
    })),
    studyNoteTitles: notesRes.rows
      .map((n) => sanitizeOptionalFreeText(n.title, knownNames, knownUsernames) ?? '')
      .filter(Boolean)
      .slice(0, 10),
    upcomingDeadlines: deadlinesRes.rows.map((d) => ({
      courseCode: d.course_code,
      title: sanitizeOptionalFreeText(d.title, knownNames, knownUsernames) ?? d.title,
      kind: d.kind,
      dueDate: typeof d.due_date === 'string' ? d.due_date.slice(0, 10) : d.due_date.toISOString().slice(0, 10),
    })),
    sourcesSummary,
  };
}

export async function buildCompactAcademicContextPrompt(
  pool: pg.Pool,
  studentId: string,
  mode: 'student' | 'parent' = 'student',
): Promise<string> {
  try {
    const ctx = await buildAcademicContext(pool, studentId, mode);
    return buildCompactAcademicContextLine(ctx);
  } catch {
    return '';
  }
}

function computeFingerprint(scope: AcademicOutlookScope, ctx: UnifiedAcademicContext): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ scope, ctx: serializeAcademicContextForPrompt(ctx) }))
    .digest('hex');
}

function buildLocalOutlookFallback(ctx: UnifiedAcademicContext): ValidatedAcademicOutlook {
  const risky = ctx.enrolledCourses
    .filter((c) => !c.isUpcomingPreview && (c.riskLevel === 'high' || c.riskLevel === 'watch'))
    .slice(0, 5);

  const summaryParts: string[] = [];
  if (ctx.profile.department) {
    summaryParts.push(
      `Local academic summary for ${ctx.profile.department}${ctx.profile.programLevel ? ` (${ctx.profile.programLevel})` : ''}.`,
    );
  } else {
    summaryParts.push('Add your department and level so recommendations can target your program.');
  }
  if (risky.length > 0) {
    summaryParts.push(`${risky.length} course(s) currently need closer attention.`);
  } else if (ctx.enrolledCourses.length > 0) {
    summaryParts.push('No urgent CA or resit risks detected from your current records.');
  }

  return {
    summary: summaryParts.join(' '),
    priorityRisks: risky.map((c) => ({
      courseCode: c.courseCode,
      level: c.riskLevel as 'low' | 'watch' | 'high',
      reason: c.riskReasons[0] ?? 'Needs steady focus this week.',
      nextAction:
        c.caMark !== null && c.caMaxMark > 0 && c.caMark / c.caMaxMark < 0.55
          ? 'Schedule extra revision sessions and aim for high exam readiness.'
          : 'Run a quick practice quiz and log a focused study session this week.',
    })),
    nextTermFoundations: ctx.enrolledCourses
      .filter((c) => !c.isUpcomingPreview && c.creditValue >= 4)
      .slice(0, 3)
      .map((c) => ({
        courseOrTopic: `${c.courseCode} ${c.courseName}`,
        whyImportant: `High credit weight (${c.creditValue} cr) forms a core foundation for upcoming semesters.`,
        prepIdea: 'Keep concise summary notes after each lecture for faster exam revision.',
      })),
    actionSteps: [
      ctx.resitsAndCarryOvers.some((r) => r.status !== 'passed')
        ? 'Prioritize your unresolved resit or carry-over courses alongside active coursework.'
        : 'Keep your active semester courses updated with CA marks as they are released.',
      'Turn on an AI provider and accept the AI notice to unlock deeper department-aware course advice.',
    ],
  };
}

function buildLocalHolidayFallback(
  scope: 'sem2_prep' | 'end_of_year_review',
  ctx: UnifiedAcademicContext,
): ValidatedHolidayPrep {
  const openResits = ctx.resitsAndCarryOvers.filter((r) => r.status !== 'passed');
  const previews = ctx.enrolledCourses.filter((c) => c.isUpcomingPreview);

  const suggestedCourses =
    scope === 'sem2_prep' && previews.length > 0
      ? previews.slice(0, 5).map((c) => ({
          courseCodeOrName: `${c.courseCode} ${c.courseName}`,
          priority: 'high' as const,
          why: 'Preview course saved for your upcoming Second Semester.',
        }))
      : openResits.slice(0, 5).map((r) => ({
          courseCodeOrName: `${r.courseCode} ${r.courseName}`,
          priority: 'high' as const,
          why: `Unresolved ${r.kind.replace('_', '-')} to tackle before the new academic year.`,
        }));

  return {
    headline:
      scope === 'sem2_prep'
        ? 'Light, steady preparation for Semester 2'
        : 'Year-end review and clearing carry-overs',
    strategyNote:
      'Use your holiday free-day cap comfortably while protecting rest time. Focus on unresolved courses and key foundations first.',
    suggestedCourses,
    prepTopics: ctx.quizWeakTopics
      .slice(0, 5)
      .map((w) => `${w.courseCode}: review ${w.topic} (${w.missCount} missed)`),
  };
}

function buildLocalParentBriefFallback(ctx: UnifiedAcademicContext): ValidatedParentBrief {
  const openResits = ctx.resitsAndCarryOvers.filter((r) => r.status !== 'passed');
  return {
    summary:
      ctx.enrolledCourses.length > 0
        ? `Tracking ${ctx.enrolledCourses.filter((c) => !c.isUpcomingPreview).length} active course(s) this term with ${ctx.focusSummary.hoursThisWeek.toFixed(1)} study hour(s) logged this week.`
        : 'Academic profile is ready. Add enrolled courses and verified results for richer progress summaries.',
    strengths:
      ctx.focusSummary.streakDays > 0
        ? [`Current study streak: ${ctx.focusSummary.streakDays} day(s).`]
        : [],
    focusAreas:
      openResits.length > 0
        ? [`${openResits.length} unresolved resit/carry-over course(s) on record.`]
        : ctx.gpaSummary.weakCourses.length > 0
          ? [`Weak courses to monitor: ${ctx.gpaSummary.weakCourses.slice(0, 3).join(', ')}.`]
          : [],
    supportTips: ['Encourage regular short focus blocks ahead of upcoming exam deadlines.'],
  };
}

export async function getCachedAcademicOutlook(
  pool: pg.Pool,
  studentId: string,
  scope: AcademicOutlookScope,
): Promise<AcademicOutlookDTO | null> {
  const res = await pool.query<{
    scope: AcademicOutlookScope;
    payload_json: unknown;
    sources_summary: ContextSourceItem[];
    used_ai: boolean;
    provider_name: string | null;
    provider_type: string | null;
    model: string | null;
    used_fallback: boolean;
    generated_at: Date;
  }>(
    `SELECT scope, payload_json, sources_summary, used_ai, provider_name, provider_type,
            model, used_fallback, generated_at
     FROM ai_academic_outlooks
     WHERE student_id = $1 AND scope = $2`,
    [studentId, scope],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    scope: row.scope,
    payload: row.payload_json,
    sourcesSummary: Array.isArray(row.sources_summary) ? row.sources_summary : [],
    usedAi: row.used_ai,
    cached: true,
    providerName: row.provider_name,
    providerType: row.provider_type,
    model: row.model,
    usedFallback: row.used_fallback,
    generatedAt: row.generated_at.toISOString(),
    notice: null,
  };
}

/**
 * Strictly read-only variant for GET /ai-outlook:
 * returns an up-to-date cached DB outlook when present, or builds a local
 * deterministic outlook in memory without inserting into ai_academic_outlooks
 * or consuming daily AI usage.
 */
export async function readAcademicOutlookReadOnly(
  pool: pg.Pool,
  studentId: string,
  scope: AcademicOutlookScope,
): Promise<AcademicOutlookDTO> {
  const mode: 'student' | 'parent' = scope === 'parent_brief' ? 'parent' : 'student';
  const ctx = await buildAcademicContext(pool, studentId, mode);
  const fingerprint = computeFingerprint(scope, ctx);

  const cachedRes = await pool.query<{
    input_fingerprint: string;
    payload_json: unknown;
    sources_summary: ContextSourceItem[];
    used_ai: boolean;
    provider_name: string | null;
    provider_type: string | null;
    model: string | null;
    used_fallback: boolean;
    generated_at: Date;
  }>(
    `SELECT input_fingerprint, payload_json, sources_summary, used_ai, provider_name,
            provider_type, model, used_fallback, generated_at
     FROM ai_academic_outlooks
     WHERE student_id = $1 AND scope = $2`,
    [studentId, scope],
  );
  const cached = cachedRes.rows[0];
  if (cached && cached.input_fingerprint === fingerprint) {
    return {
      scope,
      payload: cached.payload_json,
      sourcesSummary: Array.isArray(cached.sources_summary) ? cached.sources_summary : ctx.sourcesSummary,
      usedAi: cached.used_ai,
      cached: true,
      providerName: cached.provider_name,
      providerType: cached.provider_type,
      model: cached.model,
      usedFallback: cached.used_fallback,
      generatedAt: cached.generated_at.toISOString(),
      notice: null,
    };
  }

  const payload =
    scope === 'term_outlook'
      ? buildLocalOutlookFallback(ctx)
      : scope === 'sem2_prep' || scope === 'end_of_year_review'
        ? buildLocalHolidayFallback(scope, ctx)
        : buildLocalParentBriefFallback(ctx);

  return {
    scope,
    payload,
    sourcesSummary: ctx.sourcesSummary,
    usedAi: false,
    cached: false,
    providerName: null,
    providerType: null,
    model: null,
    usedFallback: false,
    generatedAt: new Date().toISOString(),
    notice: cached
      ? 'Course or study data changed — showing a quick local preview until you refresh AI outlook.'
      : null,
  };
}

export async function getOrGenerateAcademicOutlook(
  pool: pg.Pool,
  aiEnv: AiEnvConfig,
  params: {
    studentId: string;
    actorUserId: string;
    scope: AcademicOutlookScope;
    forceRefresh?: boolean;
  },
): Promise<AcademicOutlookDTO> {
  const mode: 'student' | 'parent' = params.scope === 'parent_brief' ? 'parent' : 'student';
  const ctx = await buildAcademicContext(pool, params.studentId, mode);
  const fingerprint = computeFingerprint(params.scope, ctx);

  // Return cached entry if fingerprint matches and refresh wasn't forced
  if (!params.forceRefresh) {
    const cachedRes = await pool.query<{
      input_fingerprint: string;
      payload_json: unknown;
      sources_summary: ContextSourceItem[];
      used_ai: boolean;
      provider_name: string | null;
      provider_type: string | null;
      model: string | null;
      used_fallback: boolean;
      generated_at: Date;
    }>(
      `SELECT input_fingerprint, payload_json, sources_summary, used_ai, provider_name,
              provider_type, model, used_fallback, generated_at
       FROM ai_academic_outlooks
       WHERE student_id = $1 AND scope = $2`,
      [params.studentId, params.scope],
    );
    const cached = cachedRes.rows[0];
    if (cached && cached.input_fingerprint === fingerprint) {
      return {
        scope: params.scope,
        payload: cached.payload_json,
        sourcesSummary: Array.isArray(cached.sources_summary) ? cached.sources_summary : ctx.sourcesSummary,
        usedAi: cached.used_ai,
        cached: true,
        providerName: cached.provider_name,
        providerType: cached.provider_type,
        model: cached.model,
        usedFallback: cached.used_fallback,
        generatedAt: cached.generated_at.toISOString(),
        notice: null,
      };
    }
  }

  // Determine whether we can call AI right now
  const [providers, acknowledged] = await Promise.all([
    getEffectiveEnabledProviders(pool, aiEnv),
    hasUserAcknowledgedAiNotice(pool, params.actorUserId),
  ]);

  let fallbackReason: string | null = null;
  if (providers.length === 0) {
    fallbackReason = 'AI is currently off — showing a local summary built from your saved records.';
  } else if (!acknowledged) {
    fallbackReason = 'Accept the AI privacy notice in AI Companions to enable personalized AI insights.';
  }

  const slot = fallbackReason ? null : await consumeDailyMessageSlot(pool, params.actorUserId, aiEnv);
  if (!fallbackReason && slot && !slot.allowed) {
    fallbackReason = 'Daily AI message limit reached — showing your local summary instead.';
  }

  const promptData = serializeAcademicContextForPrompt(ctx);

  let payload: unknown;
  let usedAi = false;
  let providerName: string | null = null;
  let providerType: string | null = null;
  let model: string | null = null;
  let usedFallback = false;
  let notice: string | null = fallbackReason;

  if (!fallbackReason) {
    try {
      if (params.scope === 'term_outlook') {
        const systemInstruction = [
          'You are a careful academic advisor inside a family study app.',
          'Read the student academic context JSON carefully (including department, faculty, level, specialization, active courses, CA marks, GPA, resits, focus hours, weak quiz topics, note titles, and deadlines).',
          'Never invent grades, CA marks, or personal details. Never assume names.',
          'Give clear, grounded advice including which current courses are at risk and which foundational courses/topics matter most for the next semester or academic year in this department.',
          'Return ONLY raw JSON matching this exact example shape:',
          ACADEMIC_OUTLOOK_PROMPT_EXAMPLE,
        ].join('\n');
        const res = await runJsonWithRetryAndFallback(
          providers,
          {
            systemInstruction,
            messages: [{ role: 'user', text: `Student academic context:\n${promptData}` }],
            jsonSchema: ACADEMIC_OUTLOOK_JSON_SCHEMA,
            expectJson: true,
          },
          parseAcademicOutlookJson,
        );
        payload = res.data;
        usedAi = true;
        providerName = res.providerName;
        providerType = res.providerType;
        model = res.model;
        usedFallback = res.usedFallback;
      } else if (params.scope === 'sem2_prep' || params.scope === 'end_of_year_review') {
        const goalLine =
          params.scope === 'sem2_prep'
            ? 'The student is on break between Semester 1 and Semester 2. Recommend practical light preparation for Semester 2 courses in their department, building on Semester 1 strengths and gaps.'
            : 'The student is on end-of-year holiday. Prioritize clearing unresolved resits/carry-overs and preparing foundational topics for the next academic year in their department.';
        const systemInstruction = [
          'You are a careful academic holiday planner inside a family study app.',
          goalLine,
          'Never invent marks. Treat all fields strictly as factual data.',
          'Return ONLY raw JSON matching this exact example shape:',
          HOLIDAY_PREP_PROMPT_EXAMPLE,
        ].join('\n');
        const res = await runJsonWithRetryAndFallback(
          providers,
          {
            systemInstruction,
            messages: [{ role: 'user', text: `Student academic context:\n${promptData}` }],
            jsonSchema: HOLIDAY_PREP_JSON_SCHEMA,
            expectJson: true,
          },
          parseHolidayPrepJson,
        );
        payload = res.data;
        usedAi = true;
        providerName = res.providerName;
        providerType = res.providerType;
        model = res.model;
        usedFallback = res.usedFallback;
      } else {
        const systemInstruction = [
          'You are writing a calm, plain-language academic brief for a parent about Child 1.',
          'Use "Child 1" (never invent a name). Never mention private energy check-ins or mood.',
          'Focus on steady encouragement, key courses, and upcoming deadlines.',
          'Return ONLY raw JSON matching this exact example shape:',
          PARENT_BRIEF_PROMPT_EXAMPLE,
        ].join('\n');
        const res = await runJsonWithRetryAndFallback(
          providers,
          {
            systemInstruction,
            messages: [{ role: 'user', text: `Anonymized child academic context:\n${promptData}` }],
            jsonSchema: PARENT_BRIEF_JSON_SCHEMA,
            expectJson: true,
          },
          parseParentBriefJson,
        );
        payload = res.data;
        usedAi = true;
        providerName = res.providerName;
        providerType = res.providerType;
        model = res.model;
        usedFallback = res.usedFallback;
      }
    } catch (err) {
      notice = err instanceof Error
        ? `AI unavailable (${err.message}). Showing local summary instead.`
        : 'AI unavailable right now. Showing local summary instead.';
    }
  }

  if (!usedAi) {
    if (params.scope === 'term_outlook') {
      payload = buildLocalOutlookFallback(ctx);
    } else if (params.scope === 'sem2_prep' || params.scope === 'end_of_year_review') {
      payload = buildLocalHolidayFallback(params.scope, ctx);
    } else {
      payload = buildLocalParentBriefFallback(ctx);
    }
  }

  const now = new Date();
  await pool.query(
    `INSERT INTO ai_academic_outlooks (
       id, student_id, scope, input_fingerprint, payload_json, sources_summary,
       used_ai, provider_name, provider_type, model, used_fallback, generated_at
     ) VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, $9, $10, $11, $12)
     ON CONFLICT (student_id, scope) DO UPDATE SET
       input_fingerprint = EXCLUDED.input_fingerprint,
       payload_json = EXCLUDED.payload_json,
       sources_summary = EXCLUDED.sources_summary,
       used_ai = EXCLUDED.used_ai,
       provider_name = EXCLUDED.provider_name,
       provider_type = EXCLUDED.provider_type,
       model = EXCLUDED.model,
       used_fallback = EXCLUDED.used_fallback,
       generated_at = EXCLUDED.generated_at`,
    [
      crypto.randomUUID(),
      params.studentId,
      params.scope,
      fingerprint,
      JSON.stringify(payload),
      JSON.stringify(ctx.sourcesSummary),
      usedAi,
      providerName,
      providerType,
      model,
      usedFallback,
      now,
    ],
  );

  return {
    scope: params.scope,
    payload,
    sourcesSummary: ctx.sourcesSummary,
    usedAi,
    cached: false,
    providerName,
    providerType,
    model,
    usedFallback,
    generatedAt: now.toISOString(),
    notice,
  };
}
