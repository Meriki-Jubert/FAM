/**
 * Deterministic, rule-based notification builders and evaluators (no AI).
 * Each builder returns a stable dedupeKey enforced by UNIQUE (recipient_user_id, dedupe_key).
 */

export type NotificationEventType =
  | 'result_new'
  | 'result_verified'
  | 'comment_new'
  | 'gpa_change'
  | 'weekly_target_hit'
  | 'weekly_target_missed';

export type NotificationTargetTab = 'results' | 'gpa' | 'focus' | 'league' | 'home';

export interface NotificationDraft {
  eventType: NotificationEventType;
  dedupeKey: string;
  title: string;
  message: string;
  targetTab: NotificationTargetTab;
  relatedStudentId: string;
  relatedResultId: string | null;
}

/** A GPA shift of >= 10% of the grading scale maximum counts as a "big GPA change". */
export const BIG_GPA_CHANGE_THRESHOLD_PCT = 10;

function trimText(value: string, maxLen: number): string {
  const clean = value.trim().replace(/\s+/g, ' ');
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

function formatHours(minutes: number): string {
  const h = minutes / 60;
  const rounded = Math.round(h * 10) / 10;
  return `${rounded % 1 === 0 ? rounded.toFixed(0) : rounded.toFixed(1)}h`;
}

export function buildNewResultNotification(input: {
  resultId: string;
  studentId: string;
  studentName: string;
  institution: string;
  academicYear: string;
  semester: string;
}): NotificationDraft {
  return {
    eventType: 'result_new',
    dedupeKey: `result_new:${input.resultId}`,
    title: `New result uploaded · ${input.studentName}`,
    message: `${input.studentName} uploaded a result PDF for ${input.institution} (${input.academicYear}, ${input.semester}).`,
    targetTab: 'results',
    relatedStudentId: input.studentId,
    relatedResultId: input.resultId,
  };
}

export function buildVerifiedResultNotification(input: {
  resultId: string;
  studentId: string;
  studentName: string;
  academicYear: string;
  semester: string;
  /** Stable event marker (e.g. second-precision ISO timestamp of verification). */
  verificationStamp: string;
}): NotificationDraft {
  const stamp = input.verificationStamp.trim().slice(0, 19);
  return {
    eventType: 'result_verified',
    dedupeKey: `result_verified:${input.resultId}:${stamp}`,
    title: `Result verified · ${input.studentName}`,
    message: `${input.studentName} verified grades for ${input.academicYear}, ${input.semester}.`,
    targetTab: 'results',
    relatedStudentId: input.studentId,
    relatedResultId: input.resultId,
  };
}

export function buildCommentNotification(input: {
  commentId: string;
  resultId: string;
  studentId: string;
  authorName: string;
  authorRole: 'parent' | 'student';
  academicYear: string;
  semester: string;
  body: string;
}): NotificationDraft {
  const actionLabel = input.authorRole === 'student' ? 'replied on' : 'commented on';
  return {
    eventType: 'comment_new',
    dedupeKey: `comment_new:${input.commentId}`,
    title: `${input.authorName} ${actionLabel} a result`,
    message: `${input.academicYear} · ${input.semester}: "${trimText(input.body, 140)}"`,
    targetTab: 'results',
    relatedStudentId: input.studentId,
    relatedResultId: input.resultId,
  };
}

export function evaluateBigGpaChange(input: {
  studentId: string;
  studentName: string;
  resultId: string;
  maxGpa: number;
  prevSemesterLabel: string;
  prevGpa: number;
  latestSemesterLabel: string;
  latestGpa: number;
}): NotificationDraft | null {
  if (!Number.isFinite(input.maxGpa) || input.maxGpa <= 0) return null;
  if (!Number.isFinite(input.prevGpa) || !Number.isFinite(input.latestGpa)) return null;

  const prevPct = (input.prevGpa / input.maxGpa) * 100;
  const latestPct = (input.latestGpa / input.maxGpa) * 100;
  const deltaPct = Math.round((latestPct - prevPct) * 10) / 10;

  if (Math.abs(deltaPct) < BIG_GPA_CHANGE_THRESHOLD_PCT) {
    return null;
  }

  const direction = deltaPct > 0 ? 'up' : 'down';
  const sign = deltaPct > 0 ? '+' : '';
  return {
    eventType: 'gpa_change',
    dedupeKey: `gpa_change:${input.resultId}:${latestPct.toFixed(1)}:${prevPct.toFixed(1)}`,
    title: `Big GPA shift ${direction} · ${input.studentName}`,
    message: `${input.studentName}'s verified GPA moved ${sign}${deltaPct.toFixed(1)}% of scale (${input.prevGpa.toFixed(2)} in ${input.prevSemesterLabel} → ${input.latestGpa.toFixed(2)}/${input.maxGpa} in ${input.latestSemesterLabel}).`,
    targetTab: 'gpa',
    relatedStudentId: input.studentId,
    relatedResultId: input.resultId,
  };
}

export function evaluateWeeklyTargetOutcome(input: {
  studentId: string;
  studentName: string;
  weekStart: string;
  weekEnd: string;
  weekMinutes: number;
  weeklyTargetMinutes: number;
}): NotificationDraft | null {
  if (!Number.isFinite(input.weeklyTargetMinutes) || input.weeklyTargetMinutes <= 0) return null;
  const safeMinutes = Math.max(0, Math.floor(input.weekMinutes));
  const hit = safeMinutes >= input.weeklyTargetMinutes;

  return {
    eventType: hit ? 'weekly_target_hit' : 'weekly_target_missed',
    dedupeKey: `weekly_target:${input.studentId}:${input.weekStart}:${hit ? 'hit' : 'missed'}`,
    title: hit
      ? `Weekly target hit · ${input.studentName}`
      : `Weekly target missed · ${input.studentName}`,
    message: hit
      ? `${input.studentName} studied ${formatHours(safeMinutes)} vs ${formatHours(input.weeklyTargetMinutes)} goal (${input.weekStart} to ${input.weekEnd}).`
      : `${input.studentName} studied ${formatHours(safeMinutes)} of ${formatHours(input.weeklyTargetMinutes)} goal (${input.weekStart} to ${input.weekEnd}).`,
    targetTab: 'focus',
    relatedStudentId: input.studentId,
    relatedResultId: null,
  };
}
