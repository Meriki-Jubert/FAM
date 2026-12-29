/**
 * Pure, deterministic Phase 12 Academics engine.
 * Zero DB, zero network, zero AI. Timezone: Africa/Douala.
 */

export type SemesterName = 'First Semester' | 'Second Semester';
export type EnrollmentType = 'regular' | 'resit' | 'carry_over';
export type HolidayModeOverride = 'auto' | 'on' | 'off';
export type HolidayKind = 'sem1_to_sem2' | 'end_of_year';
export type HolidayStateReason = 'active_term' | 'auto_date' | 'manual_on' | 'manual_off';

export interface EffectiveHolidayState {
  isHoliday: boolean;
  reason: HolidayStateReason;
  holidayKind: HolidayKind | null;
  effectiveEndDate: string | null;
  label: string;
}

export interface EnrolledCourseMatchInput {
  id: string;
  courseCode: string;
  courseName: string;
  creditValue: number;
  enrollmentType: EnrollmentType;
  caMark: number | null;
  caMaxMark: number;
  academicYear: string;
  semester: SemesterName;
}

export interface ResultMatchRowInput {
  courseCode: string;
  courseName?: string | null;
  creditValue?: number | null;
  caMark?: number | null;
  examMark?: number | null;
  mark?: number | null;
  grade?: string | null;
}

export type ResultRowMatchStatus =
  | 'matched'
  | 'ca_mismatch'
  | 'credit_mismatch'
  | 'both_mismatch'
  | 'unregistered';

export interface MatchedResultRow {
  inputCourseCode: string;
  normalizedCode: string;
  matchStatus: ResultRowMatchStatus;
  enrolledCourseId: string | null;
  enrolledCourseName: string | null;
  enrolledCreditValue: number | null;
  enrolledCaMark: number | null;
  enrolledCaMaxMark: number | null;
  enrollmentType: EnrollmentType | null;
  suggestedCourseName: string | null;
  suggestedCreditValue: number | null;
  suggestedCaMark: number | null;
  notes: string[];
}

export interface ResultAutoMatchSummary {
  rows: MatchedResultRow[];
  matchedCount: number;
  mismatchCount: number;
  unregisteredCount: number;
}

export interface VerifiedAttemptInput {
  resultId: string;
  academicYear: string;
  semester: string;
  courseCode: string;
  courseName: string;
  creditValue: number;
  caMark: number | null;
  examMark: number | null;
  mark: number | null;
  grade: string;
  earnsCredit: boolean;
  verifiedAt: string | null;
}

export interface EnrolledAttemptInput {
  id: string;
  academicYear: string;
  semester: SemesterName;
  courseCode: string;
  courseName: string;
  creditValue: number;
  enrollmentType: EnrollmentType;
  originSemesterLabel: string | null;
  caMark: number | null;
  caMaxMark: number;
  caUpdatedAt: string | null;
  isUpcomingPreview: boolean;
}

export interface SavedResitMeta {
  status: 'pending' | 'registered' | 'passed';
  kind: 'resit' | 'carry_over';
  targetSemester: string | null;
  note: string | null;
}

export interface AttemptTimelineEntry {
  source: 'verified_result' | 'enrolled_course';
  academicYear: string;
  semester: string;
  semesterLabel: string;
  attemptType: EnrollmentType;
  caMark: number | null;
  caMaxMark: number | null;
  examMark: number | null;
  finalMark: number | null;
  grade: string | null;
  earnsCredit: boolean | null;
  statusLabel: string;
  recordedAt: string | null;
}

export interface CourseAttemptHistoryGroup {
  courseCode: string;
  courseName: string;
  creditValue: number;
  kind: 'resit' | 'carry_over';
  effectiveStatus: 'pending' | 'registered' | 'passed';
  targetSemester: string | null;
  note: string | null;
  attemptCount: number;
  latestGrade: string | null;
  latestSemesterLabel: string;
  isResolved: boolean;
  attempts: AttemptTimelineEntry[];
}

export type EarlyRiskLevel = 'low' | 'watch' | 'high';

export interface CourseRiskAssessment {
  level: EarlyRiskLevel;
  reasons: string[];
}

export function normalizeCourseCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, ' ');
}

export function courseCodeMatchKey(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function normalizeSemesterName(raw: string | null | undefined): SemesterName | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (/(^|\b)(first|1st|sem\s*1|semester\s*1|i|one|fall|autumn)(\b|$)/.test(s) && !s.includes('second') && !s.includes('ii')) {
    return 'First Semester';
  }
  if (/(^|\b)(second|2nd|sem\s*2|semester\s*2|ii|two|spring)(\b|$)/.test(s)) {
    return 'Second Semester';
  }
  return null;
}

function inferHolidayKind(semester: SemesterName | null): HolidayKind {
  return semester === 'First Semester' ? 'sem1_to_sem2' : 'end_of_year';
}

function holidayLabel(kind: HolidayKind): string {
  return kind === 'sem1_to_sem2'
    ? 'Semester Break (Prepare for Semester 2)'
    : 'End-of-Year Holiday (Whole-Year & Resit Review)';
}

export function resolveEffectiveHolidayState(input: {
  todayDate: string; // YYYY-MM-DD in Africa/Douala
  semester: SemesterName | null;
  termEndDate: string | null;
  fallbackWrappedEndDate?: string | null;
  holidayModeOverride: HolidayModeOverride;
  holidayKindOverride: HolidayKind | null;
}): EffectiveHolidayState {
  const effectiveEndDate = input.termEndDate ?? input.fallbackWrappedEndDate ?? null;
  const resolvedKind = input.holidayKindOverride ?? inferHolidayKind(input.semester);

  if (input.holidayModeOverride === 'off') {
    return {
      isHoliday: false,
      reason: 'manual_off',
      holidayKind: null,
      effectiveEndDate,
      label: 'Active Semester (Holiday Mode turned off manually)',
    };
  }

  if (input.holidayModeOverride === 'on') {
    return {
      isHoliday: true,
      reason: 'manual_on',
      holidayKind: resolvedKind,
      effectiveEndDate,
      label: holidayLabel(resolvedKind),
    };
  }

  // 'auto': activate automatically once today in Africa/Douala is strictly past term end date
  if (effectiveEndDate && input.todayDate > effectiveEndDate) {
    return {
      isHoliday: true,
      reason: 'auto_date',
      holidayKind: resolvedKind,
      effectiveEndDate,
      label: holidayLabel(resolvedKind),
    };
  }

  return {
    isHoliday: false,
    reason: 'active_term',
    holidayKind: null,
    effectiveEndDate,
    label: input.semester ? `Active Term (${input.semester})` : 'Active Term',
  };
}

export function matchResultRowsToEnrolledCourses(
  resultRows: ResultMatchRowInput[],
  enrolledCourses: EnrolledCourseMatchInput[],
): ResultAutoMatchSummary {
  const enrolledByKey = new Map<string, EnrolledCourseMatchInput>();
  for (const ec of enrolledCourses) {
    const key = courseCodeMatchKey(ec.courseCode);
    if (!key) continue;
    // Prefer exact match from most recently updated or first listed
    if (!enrolledByKey.has(key)) {
      enrolledByKey.set(key, ec);
    }
  }

  let matchedCount = 0;
  let mismatchCount = 0;
  let unregisteredCount = 0;

  const rows: MatchedResultRow[] = resultRows.map((row) => {
    const normalizedCode = normalizeCourseCode(row.courseCode);
    const key = courseCodeMatchKey(row.courseCode);
    const enrolled = enrolledByKey.get(key) ?? null;

    if (!enrolled) {
      unregisteredCount += 1;
      return {
        inputCourseCode: row.courseCode,
        normalizedCode,
        matchStatus: 'unregistered',
        enrolledCourseId: null,
        enrolledCourseName: null,
        enrolledCreditValue: null,
        enrolledCaMark: null,
        enrolledCaMaxMark: null,
        enrollmentType: null,
        suggestedCourseName: row.courseName?.trim() || null,
        suggestedCreditValue: row.creditValue ?? null,
        suggestedCaMark: row.caMark ?? null,
        notes: ['Not found in your enrolled courses for this term.'],
      };
    }

    const notes: string[] = [];
    const hasCaMismatch =
      enrolled.caMark !== null &&
      row.caMark !== null &&
      row.caMark !== undefined &&
      Math.abs(enrolled.caMark - row.caMark) > 0.05;

    const hasCreditMismatch =
      enrolled.creditValue > 0 &&
      row.creditValue !== null &&
      row.creditValue !== undefined &&
      Math.abs(enrolled.creditValue - row.creditValue) > 0.01;

    if (hasCaMismatch) {
      notes.push(
        `CA differs: posted ${enrolled.caMark}/${enrolled.caMaxMark} vs result slip ${row.caMark}.`,
      );
    }
    if (hasCreditMismatch) {
      notes.push(
        `Credits differ: enrolled ${enrolled.creditValue} cr vs result slip ${row.creditValue} cr.`,
      );
    }
    if (notes.length === 0) {
      notes.push(
        enrolled.enrollmentType === 'regular'
          ? 'Matched enrolled course.'
          : `Matched enrolled ${enrolled.enrollmentType === 'carry_over' ? 'carry-over' : 'resit'} course.`,
      );
    }

    let matchStatus: ResultRowMatchStatus = 'matched';
    if (hasCaMismatch && hasCreditMismatch) {
      matchStatus = 'both_mismatch';
      mismatchCount += 1;
    } else if (hasCaMismatch) {
      matchStatus = 'ca_mismatch';
      mismatchCount += 1;
    } else if (hasCreditMismatch) {
      matchStatus = 'credit_mismatch';
      mismatchCount += 1;
    } else {
      matchedCount += 1;
    }

    return {
      inputCourseCode: row.courseCode,
      normalizedCode: normalizeCourseCode(enrolled.courseCode),
      matchStatus,
      enrolledCourseId: enrolled.id,
      enrolledCourseName: enrolled.courseName,
      enrolledCreditValue: enrolled.creditValue,
      enrolledCaMark: enrolled.caMark,
      enrolledCaMaxMark: enrolled.caMaxMark,
      enrollmentType: enrolled.enrollmentType,
      suggestedCourseName: row.courseName?.trim() || enrolled.courseName,
      suggestedCreditValue: row.creditValue ?? enrolled.creditValue,
      suggestedCaMark: row.caMark ?? enrolled.caMark,
      notes,
    };
  });

  return {
    rows,
    matchedCount,
    mismatchCount,
    unregisteredCount,
  };
}

function academicYearStart(year: string): number {
  const m = /(19|20)\d{2}/.exec(year);
  return m ? Number(m[0]) : 0;
}

function semesterSortRank(semester: string): number {
  const s = semester.toLowerCase();
  if (/\b(first|1|i|one|fall|autumn)\b/.test(s)) return 1;
  if (/\b(second|2|ii|two|spring)\b/.test(s)) return 2;
  if (/\b(third|3|iii|three|summer|resit)\b/.test(s)) return 3;
  return 9;
}

export function buildCrossSemesterAttemptHistory(input: {
  verifiedAttempts: VerifiedAttemptInput[];
  enrolledAttempts: EnrolledAttemptInput[];
  savedResits: Record<string, SavedResitMeta>;
}): CourseAttemptHistoryGroup[] {
  const verifiedByKey = new Map<string, VerifiedAttemptInput[]>();
  for (const va of input.verifiedAttempts) {
    const key = courseCodeMatchKey(va.courseCode);
    if (!key) continue;
    const list = verifiedByKey.get(key) ?? [];
    list.push(va);
    verifiedByKey.set(key, list);
  }

  const enrolledByKey = new Map<string, EnrolledAttemptInput[]>();
  for (const ea of input.enrolledAttempts) {
    if (ea.isUpcomingPreview) continue;
    const key = courseCodeMatchKey(ea.courseCode);
    if (!key) continue;
    const list = enrolledByKey.get(key) ?? [];
    list.push(ea);
    enrolledByKey.set(key, list);
  }

  // Only include courses that failed a verified attempt, have >1 attempt, were enrolled as resit/carry-over, or exist in savedResits
  const relevantKeys = new Set<string>();
  for (const [key, list] of verifiedByKey.entries()) {
    if (list.some((a) => !a.earnsCredit) || list.length > 1) {
      relevantKeys.add(key);
    }
  }
  for (const [key, list] of enrolledByKey.entries()) {
    if (list.some((e) => e.enrollmentType === 'resit' || e.enrollmentType === 'carry_over')) {
      relevantKeys.add(key);
    }
  }
  for (const code of Object.keys(input.savedResits)) {
    const key = courseCodeMatchKey(code);
    if (key) relevantKeys.add(key);
  }

  const groups: CourseAttemptHistoryGroup[] = [];

  for (const key of relevantKeys) {
    const vList = verifiedByKey.get(key) ?? [];
    const eList = enrolledByKey.get(key) ?? [];

    const timeline: AttemptTimelineEntry[] = [];

    for (const va of vList) {
      timeline.push({
        source: 'verified_result',
        academicYear: va.academicYear,
        semester: va.semester,
        semesterLabel: `${va.academicYear} · ${va.semester}`,
        attemptType: 'regular',
        caMark: va.caMark,
        caMaxMark: null,
        examMark: va.examMark,
        finalMark: va.mark,
        grade: va.grade,
        earnsCredit: va.earnsCredit,
        statusLabel: va.earnsCredit ? 'Passed (credit earned)' : 'Failed / no credit',
        recordedAt: va.verifiedAt,
      });
    }

    for (const ea of eList) {
      // Avoid duplicating an enrolled course that already has a verified result in the exact same term
      const alreadyVerifiedSameTerm = vList.some(
        (va) =>
          va.academicYear.trim().toLowerCase() === ea.academicYear.trim().toLowerCase() &&
          (normalizeSemesterName(va.semester) ?? va.semester.trim().toLowerCase()) ===
            (normalizeSemesterName(ea.semester) ?? ea.semester.trim().toLowerCase()),
      );
      if (alreadyVerifiedSameTerm) continue;

      timeline.push({
        source: 'enrolled_course',
        academicYear: ea.academicYear,
        semester: ea.semester,
        semesterLabel: `${ea.academicYear} · ${ea.semester}`,
        attemptType: ea.enrollmentType,
        caMark: ea.caMark,
        caMaxMark: ea.caMaxMark,
        examMark: null,
        finalMark: null,
        grade: null,
        earnsCredit: null,
        statusLabel:
          ea.caMark !== null
            ? `In progress (CA ${ea.caMark}/${ea.caMaxMark})`
            : 'Registered (no CA yet)',
        recordedAt: ea.caUpdatedAt,
      });
    }

    timeline.sort((a, b) => {
      const ya = academicYearStart(a.academicYear);
      const yb = academicYearStart(b.academicYear);
      if (ya !== yb) return ya - yb;
      const ra = semesterSortRank(a.semester);
      const rb = semesterSortRank(b.semester);
      if (ra !== rb) return ra - rb;
      if (a.source !== b.source) return a.source === 'verified_result' ? -1 : 1;
      return (a.recordedAt ?? '').localeCompare(b.recordedAt ?? '');
    });

    // Label subsequent verified attempts as resit/carry-over when an earlier failed attempt exists
    let sawFailure = false;
    for (const entry of timeline) {
      if (entry.source === 'verified_result') {
        if (sawFailure && entry.attemptType === 'regular') {
          entry.attemptType = 'resit';
        }
        if (entry.earnsCredit === false) {
          sawFailure = true;
        }
      }
    }

    if (timeline.length === 0) continue;

    const latestVerified = [...vList].sort((a, b) => {
      const ya = academicYearStart(a.academicYear);
      const yb = academicYearStart(b.academicYear);
      if (ya !== yb) return ya - yb;
      const ra = semesterSortRank(a.semester);
      const rb = semesterSortRank(b.semester);
      if (ra !== rb) return ra - rb;
      return (a.verifiedAt ?? '').localeCompare(b.verifiedAt ?? '');
    }).at(-1);

    const sampleCode =
      eList[0]?.courseCode ?? vList[0]?.courseCode ?? key;
    const sampleName =
      eList[0]?.courseName ?? vList[vList.length - 1]?.courseName ?? sampleCode;
    const sampleCredits =
      eList[0]?.creditValue ?? vList[vList.length - 1]?.creditValue ?? 0;

    const savedKey = Object.keys(input.savedResits).find((k) => courseCodeMatchKey(k) === key);
    const saved = savedKey ? input.savedResits[savedKey] : undefined;

    const autoPassed = Boolean(latestVerified?.earnsCredit);
    const nonPassedSavedStatus =
      saved?.status === 'registered' || saved?.status === 'pending' ? saved.status : null;
    const effectiveStatus: CourseAttemptHistoryGroup['effectiveStatus'] = autoPassed
      ? 'passed'
      : nonPassedSavedStatus ?? (eList.length > 0 ? 'registered' : 'pending');

    const inferredKind: 'resit' | 'carry_over' =
      saved?.kind ??
      (eList.some((e) => e.enrollmentType === 'carry_over') ? 'carry_over' : 'resit');

    const lastEntry = timeline[timeline.length - 1];

    groups.push({
      courseCode: normalizeCourseCode(sampleCode),
      courseName: sampleName,
      creditValue: sampleCredits,
      kind: inferredKind,
      effectiveStatus,
      targetSemester: saved?.targetSemester ?? (eList[eList.length - 1]?.semester ?? null),
      note: saved?.note ?? null,
      attemptCount: timeline.length,
      latestGrade: latestVerified?.grade ?? null,
      latestSemesterLabel: lastEntry.semesterLabel,
      isResolved: effectiveStatus === 'passed',
      attempts: timeline,
    });
  }

  return groups.sort((a, b) => {
    if (a.isResolved !== b.isResolved) return a.isResolved ? 1 : -1;
    return a.courseCode.localeCompare(b.courseCode);
  });
}

export function computeLocalCourseRiskLevel(input: {
  caMark: number | null;
  caMaxMark: number;
  creditValue: number;
  enrollmentType: EnrollmentType;
  weekStudyMinutes: number;
  quizMissCount: number;
}): CourseRiskAssessment {
  const reasons: string[] = [];
  let score = 0;

  if (input.enrollmentType === 'resit' || input.enrollmentType === 'carry_over') {
    score += 2;
    reasons.push(
      input.enrollmentType === 'carry_over'
        ? 'Carry-over course requiring a pass'
        : 'Resit course requiring a pass',
    );
  }

  if (input.caMark !== null && input.caMaxMark > 0) {
    const pct = (input.caMark / input.caMaxMark) * 100;
    if (pct < 40) {
      score += 3;
      reasons.push(`Low CA mark (${Math.round(pct)}%)`);
    } else if (pct < 55) {
      score += 2;
      reasons.push(`Borderline CA mark (${Math.round(pct)}%)`);
    }
  }

  if (input.quizMissCount >= 3) {
    score += 2;
    reasons.push(`${input.quizMissCount} missed quiz topic(s)`);
  } else if (input.quizMissCount >= 1) {
    score += 1;
    reasons.push(`${input.quizMissCount} recent quiz mistake(s)`);
  }

  if (input.creditValue >= 4 && input.weekStudyMinutes < 60) {
    score += 1;
    reasons.push(`High credit weight (${input.creditValue} cr) with under 1h this week`);
  }

  const level: EarlyRiskLevel = score >= 4 ? 'high' : score >= 2 ? 'watch' : 'low';
  return { level, reasons };
}
