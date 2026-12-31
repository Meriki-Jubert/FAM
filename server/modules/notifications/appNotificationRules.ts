/**
 * Deterministic, rule-based Android-only notification builders, privacy guards,
 * lock-screen redaction, quiet-hours evaluation (Africa/Douala), grouping,
 * anti-burst suppression, and daily cap enforcement (max 5 non-alarm/day/user).
 *
 * Strictly isolated from the legacy web bell `notifications` table.
 */

export type AppNotificationChannel =
  | 'study_alarms'
  | 'results'
  | 'parent_activity'
  | 'achievements'
  | 'deadlines'
  | 'system';

export type AppNotificationTargetTab =
  | 'home'
  | 'academics'
  | 'results'
  | 'gpa'
  | 'focus'
  | 'league'
  | 'planner'
  | 'wrapped'
  | 'tools'
  | 'ai-providers'
  | 'audit'
  | 'backups'
  | 'releases'
  | 'account';

export type AppNotificationRole = 'admin' | 'parent' | 'student';

export type AppNotificationEventType =
  // Parent events
  | 'study_started'
  | 'study_finished'
  | 'study_daily_summary'
  | 'result_new'
  | 'result_verified'
  | 'result_edited_after_verify'
  | 'gpa_change'
  | 'course_failed'
  | 'resit_passed'
  | 'comment_new'
  | 'weekly_target_hit'
  | 'weekly_target_missed'
  | 'weekly_summary'
  | 'no_study_3_days'
  // Student events
  | 'result_unverified_2d'
  | 'deadline_7d'
  | 'deadline_3d'
  | 'deadline_1d'
  | 'ca_reminder'
  | 'no_courses_new_semester'
  | 'streak_at_risk'
  | 'streak_milestone'
  | 'badge_earned'
  | 'weekly_champion'
  | 'family_goal_reached'
  | 'wrapped_unlocked'
  | 'planner_ready_morning'
  | 'weekly_target_nearly_reached'
  | 'resit_upcoming'
  | 'carry_over_upcoming'
  // Admin events
  | 'backup_failed'
  | 'backup_missing_2d'
  | 'storage_low'
  | 'ai_providers_failing'
  | 'tool_pending_approval'
  | 'repeated_failed_logins'
  // General
  | 'app_version_available'
  | 'test_notification';

export interface AppNotificationDraft {
  eventType: AppNotificationEventType;
  channel: AppNotificationChannel;
  dedupeKey: string;
  groupKey: string | null;
  title: string;
  message: string;
  lockScreenTitle: string;
  lockScreenMessage: string;
  targetTab: AppNotificationTargetTab;
  relatedStudentId: string | null;
  relatedResultId: string | null;
}

export interface AppNotificationPreferencesDTO {
  studyAlarmsEnabled: boolean;
  resultsEnabled: boolean;
  parentActivityEnabled: boolean;
  achievementsEnabled: boolean;
  deadlinesEnabled: boolean;
  systemEnabled: boolean;
  quietHoursEnabled: boolean;
  quietStart: string;
  quietEnd: string;
  alarmSoundMode: 'notification' | 'alarm';
  dailyStudySummaryEnabled: boolean;
  instantModeEnabled: boolean;
  autoReturnTimeEnabled: boolean;
  updatedAt: string | null;
}

export const DEFAULT_APP_NOTIFICATION_PREFERENCES: AppNotificationPreferencesDTO = {
  studyAlarmsEnabled: true,
  resultsEnabled: true,
  parentActivityEnabled: true,
  achievementsEnabled: true,
  deadlinesEnabled: true,
  systemEnabled: true,
  quietHoursEnabled: true,
  quietStart: '22:00',
  quietEnd: '06:00',
  alarmSoundMode: 'notification',
  dailyStudySummaryEnabled: true,
  instantModeEnabled: false,
  autoReturnTimeEnabled: false,
  updatedAt: null,
};

export const DOUALA_TIMEZONE = 'Africa/Douala';
export const MAX_NON_ALARM_PER_DAY = 5;
export const STALE_ALERT_MAX_AGE_MS = 18 * 60 * 60 * 1000;

/**
 * Private student signals that MUST NEVER be routed to parents.
 */
export const PRIVATE_STUDENT_SIGNAL_TYPES = new Set<string>([
  'energy_checkin',
  'auto_return_time',
  'home_arrival',
  'welcome_home',
  'quiz_result',
  'quiz_attempt',
  'ai_chat',
  'companion_chat',
  'mood_checkin',
  'heavy_day_checkin',
]);

export const ADMIN_ONLY_EVENT_TYPES = new Set<string>([
  'backup_failed',
  'backup_missing_2d',
  'storage_low',
  'ai_providers_failing',
  'tool_pending_approval',
  'repeated_failed_logins',
]);

export function isEventAllowedForRecipient(
  eventType: string,
  recipientRole: AppNotificationRole,
): boolean {
  if (recipientRole === 'parent' && PRIVATE_STUDENT_SIGNAL_TYPES.has(eventType)) {
    return false;
  }
  if (ADMIN_ONLY_EVENT_TYPES.has(eventType) && recipientRole !== 'admin') {
    return false;
  }
  return true;
}

function trimText(value: string, maxLen: number): string {
  const clean = value.trim().replace(/\s+/g, ' ');
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

function formatDurationMinutes(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  if (safe < 60) return `${safe} min`;
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

/**
 * Scrubs numeric marks, percentages, GPA values, and letter grades from lock-screen copy.
 */
export function redactMarksAndGpa(text: string): string {
  return trimText(
    text
      .replace(/\b\d+(?:\.\d+)?\s*\/\s*\d+(?:\.\d+)?\b/g, '')
      .replace(/\b\d+(?:\.\d+)?\s*%/g, '')
      .replace(/\bGPA\s*[:=]?\s*\d+(?:\.\d+)?/gi, 'GPA updated')
      .replace(/\bgrade\s+[A-F][+-]?\b/gi, 'grade updated')
      .replace(/\s+/g, ' ')
      .trim(),
    160,
  );
}

export interface DoualaClockParts {
  dateKey: string; // YYYY-MM-DD
  weekday: number; // 0 = Sun, 1 = Mon, ... 6 = Sat
  hour: number;
  minute: number;
  hhmm: string;
  hourBucket: string; // YYYY-MM-DDTHH
}

export function getDoualaClockParts(nowMs: number = Date.now()): DoualaClockParts {
  // Africa/Douala is UTC+1 year-round (no daylight saving transitions).
  const doualaMs = nowMs + 60 * 60 * 1000;
  const d = new Date(doualaMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const hour = d.getUTCHours();
  const minute = d.getUTCMinutes();
  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  const dateKey = `${y}-${m}-${day}`;
  return {
    dateKey,
    weekday: d.getUTCDay(),
    hour,
    minute,
    hhmm: `${hh}:${mm}`,
    hourBucket: `${dateKey}T${hh}`,
  };
}

export function normalizeHhmm(value: string): string | null {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const sec = m[3] !== undefined ? Number(m[3]) : 0;
  if (h < 0 || h > 23 || min < 0 || min > 59 || sec < 0 || sec > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function hhmmToMinutes(hhmm: string): number {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return -1;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return -1;
  return h * 60 + min;
}

export function isValidHhmm(value: string): boolean {
  return hhmmToMinutes(value) >= 0;
}

export function isWithinQuietHours(
  nowHhmm: string,
  quietStart: string = '22:00',
  quietEnd: string = '06:00',
): boolean {
  const now = hhmmToMinutes(nowHhmm);
  const start = hhmmToMinutes(quietStart);
  const end = hhmmToMinutes(quietEnd);
  if (now < 0 || start < 0 || end < 0 || start === end) return false;
  if (start > end) {
    // Overnight window, e.g. 22:00 -> 06:00
    return now >= start || now < end;
  }
  return now >= start && now < end;
}

export function isChannelEnabled(
  channel: AppNotificationChannel,
  prefs: Pick<
    AppNotificationPreferencesDTO,
    | 'studyAlarmsEnabled'
    | 'resultsEnabled'
    | 'parentActivityEnabled'
    | 'achievementsEnabled'
    | 'deadlinesEnabled'
    | 'systemEnabled'
  >,
): boolean {
  switch (channel) {
    case 'study_alarms':
      return prefs.studyAlarmsEnabled;
    case 'results':
      return prefs.resultsEnabled;
    case 'parent_activity':
      return prefs.parentActivityEnabled;
    case 'achievements':
      return prefs.achievementsEnabled;
    case 'deadlines':
      return prefs.deadlinesEnabled;
    case 'system':
      return prefs.systemEnabled;
  }
}

// ---------------------------------------------------------------------------
// Parent Event Builders (positive wording, lock-screen hides marks & GPA)
// ---------------------------------------------------------------------------

export function buildStudyStartedForParent(input: {
  studentId: string;
  studentName: string;
  courseCode: string;
  courseName: string;
  startedAtMs?: number;
}): AppNotificationDraft {
  const clock = getDoualaClockParts(input.startedAtMs ?? Date.now());
  const name = trimText(input.studentName, 40);
  const course = trimText(`${input.courseCode} ${input.courseName}`.trim(), 60);
  return {
    eventType: 'study_started',
    channel: 'parent_activity',
    // Strict limit: at most 1 start alert per child per hour
    dedupeKey: `app:study_started:${input.studentId}:${clock.hourBucket}`,
    groupKey: `study:${input.studentId}`,
    title: `${name} started studying`,
    message: `${name} began a study session for ${course}.`,
    lockScreenTitle: 'Study update',
    lockScreenMessage: `${name} started a study session.`,
    targetTab: 'focus',
    relatedStudentId: input.studentId,
    relatedResultId: null,
  };
}

export function buildStudyFinishedForParent(input: {
  sessionId: string;
  studentId: string;
  studentName: string;
  courseCode: string;
  durationSeconds: number;
}): AppNotificationDraft {
  const name = trimText(input.studentName, 40);
  const duration = formatDurationMinutes(input.durationSeconds / 60);
  return {
    eventType: 'study_finished',
    channel: 'parent_activity',
    dedupeKey: `app:study_finished:${input.sessionId}`,
    groupKey: `study:${input.studentId}`,
    title: `${name} finished a study session`,
    message: `${name} completed ${duration} on ${trimText(input.courseCode, 24)}. Great consistency!`,
    lockScreenTitle: 'Study update',
    lockScreenMessage: `${name} completed a study session.`,
    targetTab: 'focus',
    relatedStudentId: input.studentId,
    relatedResultId: null,
  };
}

export function buildDailyStudySummaryForParent(input: {
  studentId: string;
  studentName: string;
  dateKey: string;
  totalMinutes: number;
  sessionCount: number;
}): AppNotificationDraft {
  const name = trimText(input.studentName, 40);
  const duration = formatDurationMinutes(input.totalMinutes);
  return {
    eventType: 'study_daily_summary',
    channel: 'parent_activity',
    dedupeKey: `app:study_daily_summary:${input.studentId}:${input.dateKey}`,
    groupKey: `daily_summary:${input.dateKey}`,
    title: `Daily study summary · ${name}`,
    message:
      input.sessionCount > 0
        ? `${name} studied ${duration} across ${input.sessionCount} ${input.sessionCount === 1 ? 'session' : 'sessions'} today.`
        : `No study sessions were logged for ${name} today.`,
    lockScreenTitle: 'Daily study summary',
    lockScreenMessage: `Daily update ready for ${name}.`,
    targetTab: 'focus',
    relatedStudentId: input.studentId,
    relatedResultId: null,
  };
}

export function buildAppNewResultForParent(input: {
  resultId: string;
  studentId: string;
  studentName: string;
  academicYear: string;
  semester: string;
}): AppNotificationDraft {
  const name = trimText(input.studentName, 40);
  return {
    eventType: 'result_new',
    channel: 'results',
    dedupeKey: `app:result_new:${input.resultId}`,
    groupKey: `results:${input.studentId}`,
    title: `New result for ${name}`,
    message: `${name} uploaded a new result for ${input.academicYear}, ${input.semester}.`,
    lockScreenTitle: `New result for ${name}`,
    lockScreenMessage: 'Open FAMS to review details securely.',
    targetTab: 'results',
    relatedStudentId: input.studentId,
    relatedResultId: input.resultId,
  };
}

export function buildAppVerifiedResultForParent(input: {
  resultId: string;
  studentId: string;
  studentName: string;
  academicYear: string;
  semester: string;
  verificationStamp: string;
}): AppNotificationDraft {
  const name = trimText(input.studentName, 40);
  const stamp = input.verificationStamp.trim().slice(0, 19);
  return {
    eventType: 'result_verified',
    channel: 'results',
    dedupeKey: `app:result_verified:${input.resultId}:${stamp}`,
    groupKey: `results:${input.studentId}`,
    title: `Result verified for ${name}`,
    message: `${name} verified grades for ${input.academicYear}, ${input.semester}.`,
    lockScreenTitle: `Result verified for ${name}`,
    lockScreenMessage: 'Open FAMS to view the verified result.',
    targetTab: 'results',
    relatedStudentId: input.studentId,
    relatedResultId: input.resultId,
  };
}

export function buildResultEditedAfterVerifyForParent(input: {
  resultId: string;
  studentId: string;
  studentName: string;
  courseCode: string;
  stamp: string;
}): AppNotificationDraft {
  const name = trimText(input.studentName, 40);
  const shortStamp = input.stamp.trim().slice(0, 16);
  return {
    eventType: 'result_edited_after_verify',
    channel: 'results',
    dedupeKey: `app:result_edited_after_verify:${input.resultId}:${input.courseCode}:${shortStamp}`,
    groupKey: `results:${input.studentId}`,
    title: `Result updated for ${name}`,
    message: `${name} updated ${trimText(input.courseCode, 24)} on a previously verified result. It needs re-verification.`,
    lockScreenTitle: `Result updated for ${name}`,
    lockScreenMessage: 'Open FAMS to review the change.',
    targetTab: 'results',
    relatedStudentId: input.studentId,
    relatedResultId: input.resultId,
  };
}

export function buildAppGpaChangeForParent(input: {
  resultId: string;
  studentId: string;
  studentName: string;
  direction: 'up' | 'down';
  prevGpa: number;
  latestGpa: number;
  maxGpa: number;
  latestSemesterLabel: string;
}): AppNotificationDraft {
  const name = trimText(input.studentName, 40);
  const isUp = input.direction === 'up';
  return {
    eventType: 'gpa_change',
    channel: 'results',
    dedupeKey: `app:gpa_change:${input.resultId}:${input.latestGpa.toFixed(2)}:${input.prevGpa.toFixed(2)}`,
    groupKey: `gpa:${input.studentId}`,
    title: isUp ? `GPA moved up for ${name}` : `GPA update for ${name}`,
    message: isUp
      ? `${name}'s verified GPA rose from ${input.prevGpa.toFixed(2)} to ${input.latestGpa.toFixed(2)}/${input.maxGpa} in ${input.latestSemesterLabel}.`
      : `${name}'s verified GPA changed from ${input.prevGpa.toFixed(2)} to ${input.latestGpa.toFixed(2)}/${input.maxGpa} in ${input.latestSemesterLabel}. Check in to offer support.`,
    lockScreenTitle: `GPA update for ${name}`,
    lockScreenMessage: 'Open FAMS to view academic progress.',
    targetTab: 'gpa',
    relatedStudentId: input.studentId,
    relatedResultId: input.resultId,
  };
}

export function buildCourseFailedForParent(input: {
  resultId: string;
  studentId: string;
  studentName: string;
  courseCode: string;
  courseName: string;
}): AppNotificationDraft {
  const name = trimText(input.studentName, 40);
  return {
    eventType: 'course_failed',
    channel: 'results',
    dedupeKey: `app:course_failed:${input.resultId}:${input.courseCode.toUpperCase()}`,
    groupKey: `results:${input.studentId}`,
    title: `Extra support may help · ${name}`,
    message: `${trimText(input.courseCode, 24)} (${trimText(input.courseName, 60)}) needs a retake for ${name}. Encouraging early review can make a big difference.`,
    lockScreenTitle: `Academic update for ${name}`,
    lockScreenMessage: 'Open FAMS to see how you can help.',
    targetTab: 'results',
    relatedStudentId: input.studentId,
    relatedResultId: input.resultId,
  };
}

export function buildResitPassedForParent(input: {
  resultId: string;
  studentId: string;
  studentName: string;
  courseCode: string;
  courseName: string;
}): AppNotificationDraft {
  const name = trimText(input.studentName, 40);
  return {
    eventType: 'resit_passed',
    channel: 'achievements',
    dedupeKey: `app:resit_passed:${input.resultId}:${input.courseCode.toUpperCase()}`,
    groupKey: `achievements:${input.studentId}`,
    title: `Resit passed · ${name}!`,
    message: `${name} passed the resit for ${trimText(input.courseCode, 24)} (${trimText(input.courseName, 60)}). Way to bounce back!`,
    lockScreenTitle: `Good news for ${name}`,
    lockScreenMessage: 'Open FAMS to celebrate a milestone.',
    targetTab: 'gpa',
    relatedStudentId: input.studentId,
    relatedResultId: input.resultId,
  };
}

export function buildAppCommentNotification(input: {
  commentId: string;
  resultId: string;
  studentId: string;
  authorName: string;
  authorRole: 'parent' | 'student';
  academicYear: string;
  semester: string;
  body: string;
}): AppNotificationDraft {
  const author = trimText(input.authorName, 40);
  const isStudentReply = input.authorRole === 'student';
  return {
    eventType: 'comment_new',
    channel: 'parent_activity',
    dedupeKey: `app:comment_new:${input.commentId}`,
    groupKey: `comments:${input.resultId}`,
    title: isStudentReply ? `${author} replied on a result` : `${author} left a comment`,
    message: `${input.academicYear} · ${input.semester}: "${trimText(input.body, 120)}"`,
    lockScreenTitle: isStudentReply ? 'New reply on a result' : 'New parent comment',
    lockScreenMessage: 'Open FAMS to read the message.',
    targetTab: 'results',
    relatedStudentId: input.studentId,
    relatedResultId: input.resultId,
  };
}

export function buildWeeklySummaryForParent(input: {
  studentId: string;
  studentName: string;
  weekStart: string;
  weekMinutes: number;
  weeklyTargetMinutes: number;
  sessionCount: number;
}): AppNotificationDraft {
  const name = trimText(input.studentName, 40);
  const studied = formatDurationMinutes(input.weekMinutes);
  const target = formatDurationMinutes(input.weeklyTargetMinutes);
  return {
    eventType: 'weekly_summary',
    channel: 'parent_activity',
    dedupeKey: `app:weekly_summary:${input.studentId}:${input.weekStart}`,
    groupKey: `weekly_summary:${input.weekStart}`,
    title: `Weekly summary · ${name}`,
    message: `${name} logged ${studied} across ${input.sessionCount} ${input.sessionCount === 1 ? 'session' : 'sessions'} this week (goal: ${target}).`,
    lockScreenTitle: 'Weekly summary ready',
    lockScreenMessage: `Open FAMS for ${name}'s weekly recap.`,
    targetTab: 'focus',
    relatedStudentId: input.studentId,
    relatedResultId: null,
  };
}

export function buildGentleNoStudy3DaysForParent(input: {
  studentId: string;
  studentName: string;
  dateKey: string;
}): AppNotificationDraft {
  const name = trimText(input.studentName, 40);
  return {
    eventType: 'no_study_3_days',
    channel: 'parent_activity',
    dedupeKey: `app:no_study_3_days:${input.studentId}:${input.dateKey}`,
    groupKey: `checkin:${input.studentId}`,
    title: `Gentle check-in · ${name}`,
    message: `${name} hasn't logged a study session in the last 3 days. A quick encouraging chat could help get back into rhythm.`,
    lockScreenTitle: 'Family check-in',
    lockScreenMessage: `A gentle study update for ${name}.`,
    targetTab: 'focus',
    relatedStudentId: input.studentId,
    relatedResultId: null,
  };
}

// ---------------------------------------------------------------------------
// Student Event Builders
// ---------------------------------------------------------------------------

export function buildResultUnverified2dForStudent(input: {
  resultId: string;
  studentId: string;
  academicYear: string;
  semester: string;
}): AppNotificationDraft {
  return {
    eventType: 'result_unverified_2d',
    channel: 'results',
    dedupeKey: `app:result_unverified_2d:${input.resultId}`,
    groupKey: 'unverified_results',
    title: 'Quick check: verify your result',
    message: `Your ${input.academicYear} · ${input.semester} result has been waiting for verification for 2 days. Review it when you have a moment.`,
    lockScreenTitle: 'Result awaiting verification',
    lockScreenMessage: 'Open FAMS to confirm your grades.',
    targetTab: 'results',
    relatedStudentId: input.studentId,
    relatedResultId: input.resultId,
  };
}

export function buildDeadlineReminderForStudent(input: {
  deadlineId: string;
  studentId: string;
  kind: 'exam' | 'assignment';
  courseCode: string;
  title: string;
  daysLeft: 7 | 3 | 1;
}): AppNotificationDraft {
  const label = input.kind === 'exam' ? 'Exam' : 'Assignment';
  const when = input.daysLeft === 1 ? 'tomorrow' : `in ${input.daysLeft} days`;
  return {
    eventType: input.daysLeft === 7 ? 'deadline_7d' : input.daysLeft === 3 ? 'deadline_3d' : 'deadline_1d',
    channel: 'deadlines',
    dedupeKey: `app:deadline:${input.deadlineId}:${input.daysLeft}d`,
    groupKey: `deadlines:${input.daysLeft}d`,
    title: `${label} ${when} · ${trimText(input.courseCode, 20)}`,
    message: `${trimText(input.title, 80)} is coming up ${when}. You've got this—pace your review calmly.`,
    lockScreenTitle: `${label} reminder`,
    lockScreenMessage: `${label} due ${when}.`,
    targetTab: 'planner',
    relatedStudentId: input.studentId,
    relatedResultId: null,
  };
}

export function buildCaReminderForStudent(input: {
  studentId: string;
  weekKey: string;
  missingCount: number;
}): AppNotificationDraft {
  return {
    eventType: 'ca_reminder',
    channel: 'deadlines',
    dedupeKey: `app:ca_reminder:${input.studentId}:${input.weekKey}`,
    groupKey: 'academics_reminders',
    title: 'Remember to add your CA marks',
    message: `${input.missingCount} enrolled ${input.missingCount === 1 ? 'course doesn’t' : 'courses don’t'} have a CA mark yet. Updating them keeps your outlook accurate.`,
    lockScreenTitle: 'Academics reminder',
    lockScreenMessage: 'Update your continuous assessment progress.',
    targetTab: 'academics',
    relatedStudentId: input.studentId,
    relatedResultId: null,
  };
}

export function buildNoCoursesNewSemesterForStudent(input: {
  studentId: string;
  academicYear: string;
  semester: string;
  weekKey: string;
}): AppNotificationDraft {
  return {
    eventType: 'no_courses_new_semester',
    channel: 'deadlines',
    dedupeKey: `app:no_courses:${input.studentId}:${input.academicYear}:${input.semester}:${input.weekKey}`,
    groupKey: 'academics_reminders',
    title: `Add your courses for ${input.semester}`,
    message: `No courses are listed yet for ${input.academicYear} · ${input.semester}. Add them to unlock tailored study plans.`,
    lockScreenTitle: 'New semester setup',
    lockScreenMessage: 'Add your courses in FAMS.',
    targetTab: 'academics',
    relatedStudentId: input.studentId,
    relatedResultId: null,
  };
}

export function buildStreakAtRiskForStudent(input: {
  studentId: string;
  dateKey: string;
  streakDays: number;
}): AppNotificationDraft {
  return {
    eventType: 'streak_at_risk',
    channel: 'achievements',
    dedupeKey: `app:streak_at_risk:${input.studentId}:${input.dateKey}`,
    groupKey: 'streaks',
    title: `Keep your ${input.streakDays}-day streak going`,
    message: `Even a quick 15-minute review tonight keeps your ${input.streakDays}-day momentum alive!`,
    lockScreenTitle: 'Study streak reminder',
    lockScreenMessage: 'A quick session keeps your streak going.',
    targetTab: 'focus',
    relatedStudentId: input.studentId,
    relatedResultId: null,
  };
}

export function buildStreakMilestoneForStudent(input: {
  studentId: string;
  streakDays: number;
}): AppNotificationDraft {
  return {
    eventType: 'streak_milestone',
    channel: 'achievements',
    dedupeKey: `app:streak_milestone:${input.studentId}:${input.streakDays}d`,
    groupKey: 'achievements',
    title: `${input.streakDays}-day study streak!`,
    message: `Amazing consistency! You've shown up for ${input.streakDays} days in a row.`,
    lockScreenTitle: 'New milestone reached!',
    lockScreenMessage: 'Open FAMS to celebrate your streak.',
    targetTab: 'league',
    relatedStudentId: input.studentId,
    relatedResultId: null,
  };
}

export function buildBadgeEarnedForStudent(input: {
  studentId: string;
  badgeKey: string;
  badgeTitle: string;
  badgeDescription: string;
}): AppNotificationDraft {
  return {
    eventType: 'badge_earned',
    channel: 'achievements',
    dedupeKey: `app:badge_earned:${input.studentId}:${input.badgeKey}`,
    groupKey: 'achievements',
    title: `Badge earned: ${trimText(input.badgeTitle, 50)}`,
    message: trimText(input.badgeDescription, 140),
    lockScreenTitle: 'New badge earned!',
    lockScreenMessage: 'Open FAMS to see your achievement.',
    targetTab: 'league',
    relatedStudentId: input.studentId,
    relatedResultId: null,
  };
}

export function buildWeeklyChampionForStudent(input: {
  studentId: string;
  weekStart: string;
  weekLabel: string;
}): AppNotificationDraft {
  return {
    eventType: 'weekly_champion',
    channel: 'achievements',
    dedupeKey: `app:weekly_champion:${input.studentId}:${input.weekStart}`,
    groupKey: 'achievements',
    title: 'You’re this week’s Family Champion!',
    message: `Congratulations on leading the family study league for ${trimText(input.weekLabel, 60)}.`,
    lockScreenTitle: 'Family League update',
    lockScreenMessage: 'Open FAMS to view this week’s champion.',
    targetTab: 'league',
    relatedStudentId: input.studentId,
    relatedResultId: null,
  };
}

export function buildFamilyGoalReached(input: {
  weekStart: string;
  targetHours: number;
  rewardText: string;
  recipientId: string;
}): AppNotificationDraft {
  return {
    eventType: 'family_goal_reached',
    channel: 'achievements',
    dedupeKey: `app:family_goal_reached:${input.weekStart}`,
    groupKey: 'achievements',
    title: 'Family study goal reached!',
    message: `Together the family hit ${input.targetHours}h this week! Reward: ${trimText(input.rewardText, 80)}.`,
    lockScreenTitle: 'Family goal reached!',
    lockScreenMessage: 'Open FAMS to celebrate together.',
    targetTab: 'league',
    relatedStudentId: null,
    relatedResultId: null,
  };
}

export function buildWrappedUnlockedForStudent(input: {
  studentId: string;
  periodId: string;
  label: string;
}): AppNotificationDraft {
  return {
    eventType: 'wrapped_unlocked',
    channel: 'achievements',
    dedupeKey: `app:wrapped_unlocked:${input.periodId}`,
    groupKey: 'achievements',
    title: 'Your Semester Wrapped is ready!',
    message: `Celebrate your journey in ${trimText(input.label, 80)}. See your highlights now.`,
    lockScreenTitle: 'Semester Wrapped unlocked',
    lockScreenMessage: 'Open FAMS to view your recap.',
    targetTab: 'wrapped',
    relatedStudentId: input.studentId,
    relatedResultId: null,
  };
}

export function buildPlannerReadyMorningForStudent(input: {
  studentId: string;
  dateKey: string;
  blockCount: number;
}): AppNotificationDraft {
  return {
    eventType: 'planner_ready_morning',
    channel: 'deadlines',
    dedupeKey: `app:planner_ready:${input.studentId}:${input.dateKey}`,
    groupKey: `planner:${input.dateKey}`,
    title: 'Today’s study plan is ready',
    message: `${input.blockCount} focused ${input.blockCount === 1 ? 'block is' : 'blocks are'} lined up around your routine today.`,
    lockScreenTitle: 'Study plan ready',
    lockScreenMessage: 'Open FAMS to view today’s schedule.',
    targetTab: 'planner',
    relatedStudentId: input.studentId,
    relatedResultId: null,
  };
}

export function buildWeeklyTargetNearlyReached(input: {
  studentId: string;
  weekStart: string;
  remainingMinutes: number;
  pct: number;
}): AppNotificationDraft {
  return {
    eventType: 'weekly_target_nearly_reached',
    channel: 'achievements',
    dedupeKey: `app:weekly_target_nearly:${input.studentId}:${input.weekStart}`,
    groupKey: 'achievements',
    title: `You’re ${input.pct}% to your weekly goal!`,
    message: `Just ${formatDurationMinutes(input.remainingMinutes)} left to hit your weekly target. Great momentum!`,
    lockScreenTitle: 'Goal almost reached!',
    lockScreenMessage: 'Open FAMS to check your progress.',
    targetTab: 'focus',
    relatedStudentId: input.studentId,
    relatedResultId: null,
  };
}

export function buildResitOrCarryOverUpcoming(input: {
  studentId: string;
  kind: 'resit' | 'carry_over';
  courseCode: string;
  courseName: string;
  weekKey: string;
}): AppNotificationDraft {
  const isResit = input.kind === 'resit';
  return {
    eventType: isResit ? 'resit_upcoming' : 'carry_over_upcoming',
    channel: 'deadlines',
    dedupeKey: `app:${input.kind}_upcoming:${input.studentId}:${input.courseCode.toUpperCase()}:${input.weekKey}`,
    groupKey: 'resit_reminders',
    title: isResit
      ? `Upcoming resit · ${trimText(input.courseCode, 20)}`
      : `Carry-over course · ${trimText(input.courseCode, 20)}`,
    message: `Steady practice on ${trimText(input.courseName, 60)} will build confidence before exam day.`,
    lockScreenTitle: isResit ? 'Resit preparation reminder' : 'Carry-over course reminder',
    lockScreenMessage: 'Open FAMS to review your plan.',
    targetTab: 'gpa',
    relatedStudentId: input.studentId,
    relatedResultId: null,
  };
}

// ---------------------------------------------------------------------------
// Admin & General Event Builders
// ---------------------------------------------------------------------------

export function buildAdminBackupFailed(dateKey: string, reason?: string): AppNotificationDraft {
  return {
    eventType: 'backup_failed',
    channel: 'system',
    dedupeKey: `app:backup_failed:${dateKey}`,
    groupKey: 'admin_backups',
    title: 'Backup failed',
    message: reason ? `Latest FAMS backup failed: ${trimText(reason, 120)}.` : 'The latest FAMS backup did not complete.',
    lockScreenTitle: 'FAMS system notice',
    lockScreenMessage: 'Open FAMS admin backups to review.',
    targetTab: 'backups',
    relatedStudentId: null,
    relatedResultId: null,
  };
}

export function buildAdminBackupMissing2Days(dateKey: string, daysSince: number | null): AppNotificationDraft {
  const msg =
    daysSince === null
      ? 'No FAMS backup archive has been created yet.'
      : `No FAMS backup has been saved for ${daysSince} days.`;
  return {
    eventType: 'backup_missing_2d',
    channel: 'system',
    dedupeKey: `app:backup_missing_2d:${dateKey}`,
    groupKey: 'admin_backups',
    title: 'Backup reminder',
    message: msg,
    lockScreenTitle: 'FAMS backup reminder',
    lockScreenMessage: 'Open FAMS to create a fresh backup.',
    targetTab: 'backups',
    relatedStudentId: null,
    relatedResultId: null,
  };
}

export function buildAdminStorageLow(dateKey: string, freeMb: number, pctFree: number): AppNotificationDraft {
  return {
    eventType: 'storage_low',
    channel: 'system',
    dedupeKey: `app:storage_low:${dateKey}`,
    groupKey: 'admin_system',
    title: 'Server storage is running low',
    message: `Only ${Math.round(freeMb)} MB (${pctFree.toFixed(0)}%) free on the FAMS storage volume.`,
    lockScreenTitle: 'FAMS storage notice',
    lockScreenMessage: 'Check server disk space in FAMS.',
    targetTab: 'backups',
    relatedStudentId: null,
    relatedResultId: null,
  };
}

export function buildAdminAiProvidersFailing(dateKey: string, count: number): AppNotificationDraft {
  return {
    eventType: 'ai_providers_failing',
    channel: 'system',
    dedupeKey: `app:ai_providers_failing:${dateKey}`,
    groupKey: 'admin_system',
    title: 'All AI providers are failing',
    message: `All ${count} enabled AI providers reported errors on their latest check.`,
    lockScreenTitle: 'FAMS AI provider notice',
    lockScreenMessage: 'Open AI Providers settings in FAMS.',
    targetTab: 'ai-providers',
    relatedStudentId: null,
    relatedResultId: null,
  };
}

export function buildAdminToolPendingApproval(input: {
  toolId: string;
  toolName: string;
  versionNumber?: number;
}): AppNotificationDraft {
  const versionSuffix = input.versionNumber ? ` v${input.versionNumber}` : '';
  return {
    eventType: 'tool_pending_approval',
    channel: 'system',
    dedupeKey: `app:tool_pending:${input.toolId}:${input.versionNumber ?? 1}`,
    groupKey: 'admin_tools',
    title: 'Tool waiting for approval',
    message: `"${trimText(input.toolName, 60)}"${versionSuffix} is ready for admin review.`,
    lockScreenTitle: 'Tool awaiting approval',
    lockScreenMessage: 'Open FAMS Tools to review.',
    targetTab: 'tools',
    relatedStudentId: null,
    relatedResultId: null,
  };
}

export function buildAdminRepeatedFailedLogins(input: {
  hourBucket: string;
  attemptCount: number;
  usernameHint?: string;
}): AppNotificationDraft {
  return {
    eventType: 'repeated_failed_logins',
    channel: 'system',
    dedupeKey: `app:failed_logins:${input.hourBucket}`,
    groupKey: 'admin_security',
    title: 'Repeated failed sign-in attempts',
    message: input.usernameHint
      ? `${input.attemptCount} failed sign-in attempts detected recently (including @${trimText(input.usernameHint, 24)}).`
      : `${input.attemptCount} failed sign-in attempts detected in the last hour.`,
    lockScreenTitle: 'FAMS security notice',
    lockScreenMessage: 'Open Audit Log in FAMS to review.',
    targetTab: 'audit',
    relatedStudentId: null,
    relatedResultId: null,
  };
}

export function buildAppVersionAvailable(input: {
  releaseId: string;
  versionName: string;
  versionCode: number;
}): AppNotificationDraft {
  return {
    eventType: 'app_version_available',
    channel: 'system',
    dedupeKey: `app:release_available:${input.releaseId}`,
    groupKey: 'app_updates',
    title: `FAMS Android v${trimText(input.versionName, 24)} is available`,
    message: `A new Android app update (build ${input.versionCode}) is ready to download from Account.`,
    lockScreenTitle: 'FAMS update available',
    lockScreenMessage: 'Open FAMS Account to download.',
    targetTab: 'account',
    relatedStudentId: null,
    relatedResultId: null,
  };
}

export function buildTestNotification(nowMs: number = Date.now()): AppNotificationDraft {
  return {
    eventType: 'test_notification',
    channel: 'system',
    dedupeKey: `app:test:${nowMs}`,
    groupKey: null,
    title: 'FAMS notifications are working',
    message: `Test notification sent at ${getDoualaClockParts(nowMs).hhmm} (Africa/Douala).`,
    lockScreenTitle: 'FAMS test notification',
    lockScreenMessage: 'Your Android notifications are ready.',
    targetTab: 'account',
    relatedStudentId: null,
    relatedResultId: null,
  };
}

// ---------------------------------------------------------------------------
// Delivery Planning: Grouping, Quiet Hours, Anti-Burst, Daily 5/day Cap
// ---------------------------------------------------------------------------

export interface FeedNotificationItem {
  id: string;
  source: 'app' | 'legacy';
  eventType: string;
  channel: AppNotificationChannel;
  groupKey: string | null;
  title: string;
  message: string;
  lockScreenTitle: string;
  lockScreenMessage: string;
  targetTab: AppNotificationTargetTab;
  relatedStudentId: string | null;
  relatedResultId: string | null;
  isRead: boolean;
  deliveredAt: string | null;
  createdAt: string;
}

export interface GroupedPushNotification {
  groupId: string;
  eventIds: string[];
  channel: AppNotificationChannel;
  title: string;
  message: string;
  lockScreenTitle: string;
  lockScreenMessage: string;
  targetTab: AppNotificationTargetTab;
  relatedStudentId: string | null;
  relatedResultId: string | null;
  count: number;
  createdAt: string;
}

export interface DeliveryPlanResult {
  pushGroups: GroupedPushNotification[];
  inboxOnlyIds: string[];
  quietHoursActive: boolean;
  dailyLimit: number;
  remainingDailyBudget: number;
}

export function planNotificationDeliveryBatch(
  candidates: FeedNotificationItem[],
  options: {
    nowMs: number;
    preferences: AppNotificationPreferencesDTO;
    alreadyPushedToday: number;
    dailyLimit?: number;
    maxAgeMs?: number;
  },
): DeliveryPlanResult {
  const dailyLimit = options.dailyLimit ?? MAX_NON_ALARM_PER_DAY;
  const maxAgeMs = options.maxAgeMs ?? STALE_ALERT_MAX_AGE_MS;
  const clock = getDoualaClockParts(options.nowMs);
  const quietHoursActive =
    options.preferences.quietHoursEnabled &&
    isWithinQuietHours(clock.hhmm, options.preferences.quietStart, options.preferences.quietEnd);

  let remainingDailyBudget = Math.max(0, dailyLimit - Math.max(0, options.alreadyPushedToday));
  const inboxOnlyIds: string[] = [];
  const grouped = new Map<string, FeedNotificationItem[]>();

  // Only consider unread, undelivered items that are allowed by category preferences.
  for (const item of candidates) {
    if (item.isRead || item.deliveredAt !== null) continue;
    if (!isChannelEnabled(item.channel, options.preferences)) {
      inboxOnlyIds.push(item.id);
      continue;
    }

    const ageMs = options.nowMs - new Date(item.createdAt).getTime();
    const isFresh = Number.isFinite(ageMs) && ageMs <= maxAgeMs;
    const isTest = item.eventType === 'test_notification';

    if (!isTest && !isFresh) {
      // Anti-burst rule: never dump old alerts after being away from home Wi-Fi.
      inboxOnlyIds.push(item.id);
      continue;
    }

    if (!isTest && quietHoursActive && item.channel !== 'study_alarms') {
      inboxOnlyIds.push(item.id);
      continue;
    }

    const key = isTest ? `test:${item.id}` : item.groupKey ? `grp:${item.groupKey}` : `one:${item.id}`;
    const list = grouped.get(key) ?? [];
    list.push(item);
    grouped.set(key, list);
  }

  const pushGroups: GroupedPushNotification[] = [];
  // Deliver newest groups first while respecting the daily non-alarm cap.
  const orderedGroups = Array.from(grouped.entries()).sort((a, b) => {
    const aLatest = new Date(a[1][0]?.createdAt ?? 0).getTime();
    const bLatest = new Date(b[1][0]?.createdAt ?? 0).getTime();
    return bLatest - aLatest;
  });

  for (const [groupKey, items] of orderedGroups) {
    const head = items[0];
    const countsTowardDailyCap =
      head.channel !== 'study_alarms' && head.eventType !== 'test_notification';

    if (countsTowardDailyCap && remainingDailyBudget <= 0) {
      for (const item of items) {
        inboxOnlyIds.push(item.id);
      }
      continue;
    }

    if (countsTowardDailyCap) {
      remainingDailyBudget -= 1;
    }

    if (items.length === 1) {
      pushGroups.push({
        groupId: groupKey,
        eventIds: [head.id],
        channel: head.channel,
        title: head.title,
        message: head.message,
        lockScreenTitle: head.lockScreenTitle,
        lockScreenMessage: head.lockScreenMessage,
        targetTab: head.targetTab,
        relatedStudentId: head.relatedStudentId,
        relatedResultId: head.relatedResultId,
        count: 1,
        createdAt: head.createdAt,
      });
    } else {
      pushGroups.push({
        groupId: groupKey,
        eventIds: items.map((i) => i.id),
        channel: head.channel,
        title: `${items.length} updates · ${head.title}`,
        message: trimText(
          items
            .slice(0, 3)
            .map((i) => i.title)
            .join(' · '),
          200,
        ),
        lockScreenTitle: `${items.length} new updates in FAMS`,
        lockScreenMessage: 'Open FAMS to view your grouped notifications.',
        targetTab: head.targetTab,
        relatedStudentId: head.relatedStudentId,
        relatedResultId: head.relatedResultId,
        count: items.length,
        createdAt: head.createdAt,
      });
    }
  }

  return {
    pushGroups,
    inboxOnlyIds,
    quietHoursActive,
    dailyLimit,
    remainingDailyBudget,
  };
}
