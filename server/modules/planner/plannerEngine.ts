/**
 * Pure, deterministic rule engine for Phase 8 Adaptive Study Planner.
 * Zero DB, zero network, zero AI. Timezone: Africa/Douala (UTC+1).
 */

export type EnergyLevel = 'low' | 'ok' | 'high';
export type DeadlineKind = 'exam' | 'assignment';
export type PlanItemType = 'rest' | 'study' | 'break' | 'relax';
export type PlanItemStatus = 'pending' | 'accepted' | 'postponed' | 'dismissed' | 'completed';

export const SCHOOL_DAY_MAX_MINUTES = 180; // 3 hours
export const FREE_DAY_MAX_MINUTES = 300; // 5 hours
export const MIN_STUDY_BLOCK_MINUTES = 25;
export const MAX_STUDY_BLOCK_MINUTES = 50;
export const DEFAULT_BREAK_MINUTES = 10;
export const DEFAULT_REST_MINUTES = 30;
export const HEAVY_DAY_REST_MINUTES = 45;
export const DEFAULT_FREE_DAY_START_MINUTES = 9 * 60; // 09:00

export interface FixedCommitment {
  id: string;
  label: string;
  days: number[]; // 0=Sun..6=Sat in Africa/Douala
  startTime: string; // HH:MM
  endTime: string; // HH:MM
}

export interface RelaxationActivity {
  id: string;
  label: string;
  durationMinutes: number; // 10..60
}

export interface PlannerSettingsInput {
  usualLeaveTime: string; // HH:MM
  usualReturnTime: string; // HH:MM
  bedtime: string; // HH:MM
  fixedCommitments: FixedCommitment[];
  relaxationActivities: RelaxationActivity[];
}

export interface PlannerCheckinInput {
  planDate: string; // YYYY-MM-DD
  isSchoolDay: boolean;
  returnTime: string | null; // HH:MM
  energy: EnergyLevel;
  heavyDay: boolean;
}

export interface PlannerDeadlineInput {
  id: string;
  courseCode: string;
  courseName: string;
  kind: DeadlineKind;
  title: string;
  dueDate: string; // YYYY-MM-DD
  isCompleted: boolean;
}

export interface PlannerCourseInput {
  courseCode: string;
  courseName: string;
  creditValue: number;
  grade: string | null;
  percentMark: number | null;
  earnsCredit: boolean | null;
  isWeak: boolean;
  isResit: boolean;
  resitStatus: 'pending' | 'registered' | 'passed' | null;
  missingWeeklyHours: number;
  excluded: boolean;
}

export interface DismissalStat {
  subjectKey: string;
  label: string;
  itemType: PlanItemType;
  acceptedCount: number;
  postponedCount: number;
  dismissedCount: number;
}

export interface GeneratedPlanItem {
  sortOrder: number;
  itemType: PlanItemType;
  subjectKey: string;
  courseCode: string | null;
  courseName: string | null;
  creditValue: number | null;
  title: string;
  startTime: string;
  endTime: string;
  durationMinutes: number;
  priorityScore: number;
  reason: string;
}

export interface SuppressedSuggestion {
  subjectKey: string;
  label: string;
  itemType: PlanItemType;
  dismissedCount: number;
  acceptedCount: number;
}

export interface GeneratedDayPlan {
  planDate: string;
  isSchoolDay: boolean;
  capMinutes: number;
  effectiveStudyBudgetMinutes: number;
  plannedStudyMinutes: number;
  summaryNote: string;
  items: GeneratedPlanItem[];
  suppressed: SuppressedSuggestion[];
}

export interface RankedCourseCandidate {
  courseCode: string;
  courseName: string;
  creditValue: number;
  score: number;
  reasons: string[];
  hasUrgentDeadline: boolean;
  isResitActive: boolean;
  missingWeeklyHours: number;
  suppressed: boolean;
  dismissedCount: number;
  acceptedCount: number;
}

export function parseTimeToMinutes(hhmm: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec((hhmm ?? '').trim());
  if (!m) return null;
  const h = Number.parseInt(m[1], 10);
  const min = Number.parseInt(m[2], 10);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

export function formatMinutesToTime(totalMinutes: number): string {
  const wrapped = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  const h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function daysBetweenDateKeys(fromDate: string, toDate: string): number {
  const f = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fromDate);
  const t = /^(\d{4})-(\d{2})-(\d{2})$/.exec(toDate);
  if (!f || !t) return 999;
  const fromUtc = Date.UTC(Number(f[1]), Number(f[2]) - 1, Number(f[3]));
  const toUtc = Date.UTC(Number(t[1]), Number(t[2]) - 1, Number(t[3]));
  return Math.round((toUtc - fromUtc) / (24 * 60 * 60 * 1000));
}

export function getDayOfWeekFromDateKey(dateKey: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!m) return 1;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay();
}

export function isSubjectSuppressed(stat: DismissalStat | undefined): boolean {
  if (!stat) return false;
  if (stat.dismissedCount < 3) return false;
  const total = stat.acceptedCount + stat.dismissedCount;
  if (total === 0) return false;
  return stat.dismissedCount / total >= 0.6;
}

/**
 * Computes bedtime boundary as minutes since 00:00 (supports past-midnight bedtimes like 00:30 -> 1470).
 */
export function resolveBedtimeMinutes(bedtime: string): number {
  const raw = parseTimeToMinutes(bedtime) ?? 22 * 60;
  return raw < 6 * 60 ? raw + 1440 : raw;
}

/**
 * Computes the study time budget respecting:
 * - Hard cap: 3h (180 min) on school days, 5h (300 min) on free days
 * - Low energy or heavy day reduces workload
 * - Late return (later than usual return time) reduces workload further
 */
export function computeStudyBudgetMinutes(options: {
  isSchoolDay: boolean;
  energy: EnergyLevel;
  heavyDay: boolean;
  lateByMinutes: number;
}): { capMinutes: number; budgetMinutes: number; adjustmentNote: string | null } {
  const capMinutes = options.isSchoolDay ? SCHOOL_DAY_MAX_MINUTES : FREE_DAY_MAX_MINUTES;
  let multiplier = 1.0;
  const notes: string[] = [];

  if (options.energy === 'low') {
    multiplier *= 0.55;
    notes.push('Low energy → lighter plan');
  } else if (options.energy === 'ok' && options.heavyDay) {
    multiplier *= 0.8;
  }

  if (options.heavyDay) {
    multiplier *= options.energy === 'low' ? 0.85 : 0.78;
    notes.push('Heavy day → extra rest & shorter study target');
  }

  if (options.isSchoolDay && options.lateByMinutes >= 30) {
    if (options.lateByMinutes >= 90) {
      multiplier *= 0.55;
      notes.push(`Late return (+${options.lateByMinutes} min) → reduced work`);
    } else {
      multiplier *= 0.75;
      notes.push(`Late return (+${options.lateByMinutes} min) → lighter evening`);
    }
  }

  const scaled = Math.min(capMinutes, Math.round((capMinutes * multiplier) / 5) * 5);
  const budgetMinutes = Math.max(MIN_STUDY_BLOCK_MINUTES, scaled);
  return {
    capMinutes,
    budgetMinutes,
    adjustmentNote: notes.length > 0 ? notes.join(' · ') : null,
  };
}

export function chooseStudyBlockMinutes(energy: EnergyLevel, remainingBudget: number): number {
  const target = energy === 'high' ? 45 : energy === 'ok' ? 35 : 25;
  if (remainingBudget <= MAX_STUDY_BLOCK_MINUTES && remainingBudget >= MIN_STUDY_BLOCK_MINUTES) {
    return Math.min(target, remainingBudget);
  }
  return Math.min(MAX_STUDY_BLOCK_MINUTES, Math.max(MIN_STUDY_BLOCK_MINUTES, target));
}

export function rankCourseCandidates(options: {
  planDate: string;
  courses: PlannerCourseInput[];
  deadlines: PlannerDeadlineInput[];
  dismissalStats: DismissalStat[];
}): RankedCourseCandidate[] {
  const statByKey = new Map(options.dismissalStats.map((s) => [s.subjectKey, s]));
  const courseMap = new Map<string, PlannerCourseInput>();

  for (const c of options.courses) {
    const code = c.courseCode.trim().toUpperCase();
    courseMap.set(code, { ...c, courseCode: code });
  }

  // Ensure courses that only exist as upcoming deadlines are still eligible
  const activeDeadlinesByCourse = new Map<string, PlannerDeadlineInput[]>();
  for (const d of options.deadlines) {
    if (d.isCompleted) continue;
    const diff = daysBetweenDateKeys(options.planDate, d.dueDate);
    if (diff < -1) continue; // ignore old overdue items > 1 day past
    const code = d.courseCode.trim().toUpperCase();
    const list = activeDeadlinesByCourse.get(code) ?? [];
    list.push(d);
    activeDeadlinesByCourse.set(code, list);
    if (!courseMap.has(code)) {
      courseMap.set(code, {
        courseCode: code,
        courseName: d.courseName || code,
        creditValue: 3,
        grade: null,
        percentMark: null,
        earnsCredit: null,
        isWeak: false,
        isResit: false,
        resitStatus: null,
        missingWeeklyHours: 0,
        excluded: false,
      });
    }
  }

  const ranked: RankedCourseCandidate[] = [];

  for (const course of courseMap.values()) {
    const courseDeadlines = activeDeadlinesByCourse.get(course.courseCode) ?? [];
    if (course.excluded && courseDeadlines.length === 0) continue;

    let score = 0;
    const reasons: string[] = [];
    let hasUrgentDeadline = false;

    // 1. Exam / assignment deadline closeness
    if (courseDeadlines.length > 0) {
      let bestBonus = 0;
      let bestReason = '';
      for (const d of courseDeadlines) {
        const days = daysBetweenDateKeys(options.planDate, d.dueDate);
        const kindLabel = d.kind === 'exam' ? 'Exam' : 'Assignment';
        const kindBoost = d.kind === 'exam' ? 15 : 8;
        let closeness = 0;
        let whenText = '';
        if (days <= 0) {
          closeness = 70;
          whenText = days === 0 ? 'due today' : 'overdue';
          hasUrgentDeadline = true;
        } else if (days <= 2) {
          closeness = 58;
          whenText = days === 1 ? 'tomorrow' : `in ${days} days`;
          hasUrgentDeadline = true;
        } else if (days <= 3) {
          closeness = 48;
          whenText = `in ${days} days`;
          hasUrgentDeadline = true;
        } else if (days <= 7) {
          closeness = 34;
          whenText = `in ${days} days`;
        } else if (days <= 14) {
          closeness = 18;
          whenText = `in ${days} days`;
        } else if (days <= 30) {
          closeness = 8;
          whenText = `in ${days} days`;
        }
        const total = closeness + (closeness > 0 ? kindBoost : 0);
        if (total > bestBonus) {
          bestBonus = total;
          bestReason = `${kindLabel} ${whenText} (${d.title})`;
        }
      }
      if (bestBonus > 0) {
        score += bestBonus;
        reasons.push(bestReason);
      }
    }

    // 2. Resit status
    const isResitActive = course.isResit && course.resitStatus !== 'passed';
    if (isResitActive) {
      score += 36;
      reasons.push(
        course.resitStatus === 'registered'
          ? 'Resit registered'
          : 'Resit pending',
      );
    }

    // 3. Weak grade
    if (course.isWeak || course.earnsCredit === false) {
      score += 28;
      if (course.grade) {
        reasons.push(`Weak grade (${course.grade})`);
      } else {
        reasons.push('Needs extra support');
      }
    }

    // 4. Credit value
    if (course.creditValue > 0) {
      const creditPts = Math.min(20, course.creditValue * 3);
      score += creditPts;
      reasons.push(`${course.creditValue} credit${course.creditValue === 1 ? '' : 's'}`);
    }

    // 5. Weekly hours still missing
    if (course.missingWeeklyHours > 0.1) {
      const missingPts = Math.min(24, course.missingWeeklyHours * 6);
      score += missingPts;
      const rounded = Math.round(course.missingWeeklyHours * 10) / 10;
      reasons.push(`${rounded}h missing this week`);
    }

    // Base score so courses with no grade/deadline yet still get fair rotation
    if (score === 0) {
      score = 5;
      reasons.push('Keep steady progress');
    }

    // 6. Dismissal learning penalty / suppression
    const stat = statByKey.get(`course:${course.courseCode}`);
    const dismissedCount = stat?.dismissedCount ?? 0;
    const acceptedCount = stat?.acceptedCount ?? 0;
    const rawSuppressed = isSubjectSuppressed(stat);
    const suppressed = rawSuppressed && !hasUrgentDeadline && !isResitActive;

    if (rawSuppressed && (hasUrgentDeadline || isResitActive)) {
      reasons.push('Included despite past dismissals (urgent)');
    } else if (!suppressed && dismissedCount >= 2) {
      score = Math.max(1, score - 25);
      reasons.push('Lowered after recent dismissals');
    }

    ranked.push({
      courseCode: course.courseCode,
      courseName: course.courseName,
      creditValue: course.creditValue,
      score: Math.round(score * 10) / 10,
      reasons,
      hasUrgentDeadline,
      isResitActive,
      missingWeeklyHours: course.missingWeeklyHours,
      suppressed,
      dismissedCount,
      acceptedCount,
    });
  }

  return ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.courseCode.localeCompare(b.courseCode);
  });
}

interface Interval {
  start: number;
  end: number;
}

function getBlockedIntervals(
  commitments: FixedCommitment[],
  dayOfWeek: number,
  windowStart: number,
  windowEnd: number,
): Interval[] {
  const out: Interval[] = [];
  for (const c of commitments) {
    if (!Array.isArray(c.days) || !c.days.includes(dayOfWeek)) continue;
    const s = parseTimeToMinutes(c.startTime);
    let e = parseTimeToMinutes(c.endTime);
    if (s === null || e === null) continue;
    if (e <= s) e += 1440;
    if (e <= windowStart || s >= windowEnd) continue;
    out.push({ start: Math.max(s, windowStart), end: Math.min(e, windowEnd) });
  }
  out.sort((a, b) => a.start - b.start);
  // Merge overlaps
  const merged: Interval[] = [];
  for (const iv of out) {
    const last = merged[merged.length - 1];
    if (last && iv.start <= last.end) {
      last.end = Math.max(last.end, iv.end);
    } else {
      merged.push({ ...iv });
    }
  }
  return merged;
}

function findNextAvailableSlot(
  cursor: number,
  duration: number,
  bedtime: number,
  blocked: Interval[],
): Interval | null {
  let start = cursor;
  while (start + duration <= bedtime) {
    const end = start + duration;
    const conflict = blocked.find((b) => start < b.end && end > b.start);
    if (!conflict) {
      return { start, end };
    }
    start = conflict.end;
  }
  return null;
}

function pickRelaxActivity(
  activities: RelaxationActivity[],
  dismissalStats: DismissalStat[],
  planDate: string,
): { activity: RelaxationActivity; suppressed: SuppressedSuggestion[] } {
  const statByKey = new Map(dismissalStats.map((s) => [s.subjectKey, s]));
  const fallback: RelaxationActivity = {
    id: 'default-relax',
    label: 'Stretch, music or short walk',
    durationMinutes: 25,
  };

  if (!activities || activities.length === 0) {
    return { activity: fallback, suppressed: [] };
  }

  const suppressed: SuppressedSuggestion[] = [];
  const eligible: RelaxationActivity[] = [];
  for (const a of activities) {
    const key = `relax:${a.label.trim().toLowerCase()}`;
    const stat = statByKey.get(key);
    if (isSubjectSuppressed(stat)) {
      suppressed.push({
        subjectKey: key,
        label: a.label,
        itemType: 'relax',
        dismissedCount: stat?.dismissedCount ?? 0,
        acceptedCount: stat?.acceptedCount ?? 0,
      });
    } else {
      eligible.push(a);
    }
  }

  const pool = eligible.length > 0 ? eligible : activities;
  const dayHash = Number.parseInt(planDate.replace(/-/g, ''), 10) || 0;
  const picked = pool[dayHash % pool.length];
  return {
    activity: {
      ...picked,
      durationMinutes: Math.min(60, Math.max(10, Math.round(picked.durationMinutes || 25))),
    },
    suppressed,
  };
}

/**
 * Generates today's adaptive study plan in Africa/Douala local time.
 */
export function generateDailyStudyPlan(input: {
  settings: PlannerSettingsInput;
  checkin: PlannerCheckinInput;
  courses: PlannerCourseInput[];
  deadlines: PlannerDeadlineInput[];
  dismissalStats: DismissalStat[];
  nowMinutes?: number; // optional local Africa/Douala minutes (for mid-day plan regeneration)
}): GeneratedDayPlan {
  const { settings, checkin } = input;
  const dayOfWeek = getDayOfWeekFromDateKey(checkin.planDate);
  const usualReturnMin = parseTimeToMinutes(settings.usualReturnTime) ?? 15 * 60 + 30;
  const effectiveReturnMin = checkin.isSchoolDay
    ? parseTimeToMinutes(checkin.returnTime ?? settings.usualReturnTime) ?? usualReturnMin
    : DEFAULT_FREE_DAY_START_MINUTES;
  const bedtimeMin = resolveBedtimeMinutes(settings.bedtime);

  const lateByMinutes = checkin.isSchoolDay ? Math.max(0, effectiveReturnMin - usualReturnMin) : 0;
  const { capMinutes, budgetMinutes, adjustmentNote } = computeStudyBudgetMinutes({
    isSchoolDay: checkin.isSchoolDay,
    energy: checkin.energy,
    heavyDay: checkin.heavyDay,
    lateByMinutes,
  });

  // Round start time up to nearest 5 min; respect nowMinutes if regenerating mid-day on same day
  const rawStart = input.nowMinutes !== undefined
    ? Math.max(effectiveReturnMin, Math.ceil(input.nowMinutes / 5) * 5)
    : effectiveReturnMin;

  const blocked = getBlockedIntervals(settings.fixedCommitments, dayOfWeek, rawStart, bedtimeMin);

  const ranked = rankCourseCandidates({
    planDate: checkin.planDate,
    courses: input.courses,
    deadlines: input.deadlines,
    dismissalStats: input.dismissalStats,
  });

  const suppressedCourses: SuppressedSuggestion[] = ranked
    .filter((c) => c.suppressed)
    .map((c) => ({
      subjectKey: `course:${c.courseCode}`,
      label: `${c.courseCode} · ${c.courseName}`,
      itemType: 'study' as const,
      dismissedCount: c.dismissedCount,
      acceptedCount: c.acceptedCount,
    }));

  const eligibleCourses = ranked.filter((c) => !c.suppressed);
  const { activity: relaxActivity, suppressed: suppressedRelax } = pickRelaxActivity(
    settings.relaxationActivities,
    input.dismissalStats,
    checkin.planDate,
  );

  const items: GeneratedPlanItem[] = [];
  let cursor = rawStart;
  let sortOrder = 0;

  // If already past or too close to bedtime, schedule nothing after bedtime
  if (cursor + MIN_STUDY_BLOCK_MINUTES > bedtimeMin) {
    return {
      planDate: checkin.planDate,
      isSchoolDay: checkin.isSchoolDay,
      capMinutes,
      effectiveStudyBudgetMinutes: 0,
      plannedStudyMinutes: 0,
      summaryNote: 'Too close to bedtime to add study blocks. Rest up for tomorrow.',
      items: [],
      suppressed: [...suppressedCourses, ...suppressedRelax],
    };
  }

  // 1. Rest after school first (on school days)
  if (checkin.isSchoolDay) {
    const restDur = checkin.heavyDay || checkin.energy === 'low' ? HEAVY_DAY_REST_MINUTES : DEFAULT_REST_MINUTES;
    const restSlot = findNextAvailableSlot(cursor, restDur, bedtimeMin, blocked);
    if (restSlot) {
      items.push({
        sortOrder: sortOrder++,
        itemType: 'rest',
        subjectKey: 'rest:after_school',
        courseCode: null,
        courseName: null,
        creditValue: null,
        title: 'Rest & unwind after school',
        startTime: formatMinutesToTime(restSlot.start),
        endTime: formatMinutesToTime(restSlot.end),
        durationMinutes: restDur,
        priorityScore: 0,
        reason: checkin.heavyDay || checkin.energy === 'low'
          ? 'Rest after a heavy/low-energy school day before studying'
          : 'Decompress after school before your first focus block',
      });
      cursor = restSlot.end;
    }
  }

  // Reserve room for one relaxation activity before bedtime
  const relaxDur = relaxActivity.durationMinutes;
  const maxEndForStudy = bedtimeMin - relaxDur - (checkin.energy === 'low' ? 10 : 0);

  let plannedStudyMinutes = 0;
  let remainingBudget = budgetMinutes;
  const maxBlocks = checkin.isSchoolDay ? 6 : 10;
  const usageCount = new Map<string, number>();

  for (let blockIdx = 0; blockIdx < maxBlocks; blockIdx += 1) {
    if (eligibleCourses.length === 0) break;
    if (remainingBudget < MIN_STUDY_BLOCK_MINUTES) break;
    if (plannedStudyMinutes + MIN_STUDY_BLOCK_MINUTES > capMinutes) break;

    // Pick highest priority course that hasn't already dominated today
    let candidate = eligibleCourses[0];
    let bestEffective = -Infinity;
    for (const c of eligibleCourses) {
      const used = usageCount.get(c.courseCode) ?? 0;
      // Gently discourage repeating the same course > 2 times unless it's the only one or very urgent
      const repeatPenalty = used * (c.hasUrgentDeadline ? 18 : 38);
      const eff = c.score - repeatPenalty;
      if (eff > bestEffective) {
        bestEffective = eff;
        candidate = c;
      }
    }

    const blockDuration = Math.min(
      chooseStudyBlockMinutes(checkin.energy, remainingBudget),
      capMinutes - plannedStudyMinutes,
    );
    if (blockDuration < MIN_STUDY_BLOCK_MINUTES) break;

    const slot = findNextAvailableSlot(cursor, blockDuration, maxEndForStudy, blocked);
    if (!slot) {
      // Try a shorter 25-min minimum block if space exists before bedtime - relax
      const shortSlot =
        blockDuration > MIN_STUDY_BLOCK_MINUTES
          ? findNextAvailableSlot(cursor, MIN_STUDY_BLOCK_MINUTES, maxEndForStudy, blocked)
          : null;
      if (!shortSlot) break;
      items.push({
        sortOrder: sortOrder++,
        itemType: 'study',
        subjectKey: `course:${candidate.courseCode}`,
        courseCode: candidate.courseCode,
        courseName: candidate.courseName,
        creditValue: candidate.creditValue,
        title: `${candidate.courseCode} — ${candidate.courseName}`,
        startTime: formatMinutesToTime(shortSlot.start),
        endTime: formatMinutesToTime(shortSlot.end),
        durationMinutes: MIN_STUDY_BLOCK_MINUTES,
        priorityScore: candidate.score,
        reason: candidate.reasons.join(' · '),
      });
      cursor = shortSlot.end;
      plannedStudyMinutes += MIN_STUDY_BLOCK_MINUTES;
      remainingBudget -= MIN_STUDY_BLOCK_MINUTES;
      usageCount.set(candidate.courseCode, (usageCount.get(candidate.courseCode) ?? 0) + 1);
      break;
    }

    items.push({
      sortOrder: sortOrder++,
      itemType: 'study',
      subjectKey: `course:${candidate.courseCode}`,
      courseCode: candidate.courseCode,
      courseName: candidate.courseName,
      creditValue: candidate.creditValue,
      title: `${candidate.courseCode} — ${candidate.courseName}`,
      startTime: formatMinutesToTime(slot.start),
      endTime: formatMinutesToTime(slot.end),
      durationMinutes: blockDuration,
      priorityScore: candidate.score,
      reason: candidate.reasons.join(' · '),
    });
    cursor = slot.end;
    plannedStudyMinutes += blockDuration;
    remainingBudget -= blockDuration;
    usageCount.set(candidate.courseCode, (usageCount.get(candidate.courseCode) ?? 0) + 1);

    // Add a short break if more study time remains and fits cleanly
    if (remainingBudget >= MIN_STUDY_BLOCK_MINUTES && plannedStudyMinutes + MIN_STUDY_BLOCK_MINUTES <= capMinutes) {
      const breakSlot = findNextAvailableSlot(cursor, DEFAULT_BREAK_MINUTES, maxEndForStudy, blocked);
      if (!breakSlot) break;
      items.push({
        sortOrder: sortOrder++,
        itemType: 'break',
        subjectKey: 'break:short',
        courseCode: null,
        courseName: null,
        creditValue: null,
        title: 'Short break (water & stretch)',
        startTime: formatMinutesToTime(breakSlot.start),
        endTime: formatMinutesToTime(breakSlot.end),
        durationMinutes: DEFAULT_BREAK_MINUTES,
        priorityScore: 0,
        reason: 'Reset focus between study blocks',
      });
      cursor = breakSlot.end;
    }
  }

  // 2. Schedule exactly one relaxation activity before bedtime
  const relaxSlot = findNextAvailableSlot(cursor, relaxDur, bedtimeMin, blocked);
  if (relaxSlot) {
    items.push({
      sortOrder: sortOrder++,
      itemType: 'relax',
      subjectKey: `relax:${relaxActivity.label.trim().toLowerCase()}`,
      courseCode: null,
      courseName: null,
      creditValue: null,
      title: relaxActivity.label,
      startTime: formatMinutesToTime(relaxSlot.start),
      endTime: formatMinutesToTime(relaxSlot.end),
      durationMinutes: relaxDur,
      priorityScore: 0,
      reason: 'Scheduled daily wind-down activity before bedtime',
    });
  }

  const parts: string[] = [];
  parts.push(
    `${checkin.isSchoolDay ? 'School day' : 'Free day'} · ${plannedStudyMinutes} min planned (max ${Math.round(capMinutes / 60)}h)`,
  );
  if (adjustmentNote) parts.push(adjustmentNote);
  if (eligibleCourses.length === 0) {
    parts.push('Add a course or exam/assignment to generate study blocks');
  }

  return {
    planDate: checkin.planDate,
    isSchoolDay: checkin.isSchoolDay,
    capMinutes,
    effectiveStudyBudgetMinutes: budgetMinutes,
    plannedStudyMinutes,
    summaryNote: parts.join(' · '),
    items,
    suppressed: [...suppressedCourses, ...suppressedRelax],
  };
}
