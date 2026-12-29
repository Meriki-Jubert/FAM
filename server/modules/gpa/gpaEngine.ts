import { normalizeGradePointMap } from '../results/flags.js';
import type { RetakePolicy } from '../settings/settings.service.js';

export type ResitStatus = 'pending' | 'registered' | 'passed';

export interface GpaScaleConfig {
  id: string | null;
  name: string;
  scaleType: 'numeric' | 'letter';
  maxScore: number | null;
  letterGrades: string[];
  gradePoints: Record<string, number>;
  gradeEarnsCredit: Record<string, boolean>;
}

export interface VerifiedGradeInput {
  resultId: string;
  institution: string;
  academicYear: string;
  semester: string;
  verifiedAt: string | null;
  createdAt: string;
  courseCode: string;
  courseName: string;
  creditValue: number;
  caMark: number | null;
  examMark: number | null;
  mark: number | null;
  grade: string;
}

export interface VerifiedSemesterInput {
  resultId: string;
  institution: string;
  academicYear: string;
  semester: string;
  verifiedAt: string | null;
  createdAt: string;
  printedGpa: number | null;
  printedGpaText: string | null;
  printedCreditsEarned: number | null;
  printedAttemptedCredits: number | null;
  resultKind?: 'regular' | 'resit';
  grades: VerifiedGradeInput[];
}

export interface EvaluatedCourseAttempt {
  resultId: string;
  institution: string;
  academicYear: string;
  semester: string;
  semesterLabel: string;
  courseCode: string;
  courseName: string;
  creditValue: number;
  caMark: number | null;
  examMark: number | null;
  mark: number | null;
  maxScore: number | null;
  percentMark: number | null;
  grade: string;
  gradePoint: number | null;
  qualityPoints: number | null;
  earnsCredit: boolean;
  isWeak: boolean;
  weakReasons: string[];
  orderKey: string;
}

export interface DiscrepancyWarning {
  code: 'GPA_MISMATCH' | 'CREDITS_EARNED_MISMATCH';
  resultId: string;
  semesterLabel: string;
  message: string;
}

export interface SemesterGpaSummary {
  resultId: string;
  institution: string;
  academicYear: string;
  semester: string;
  label: string;
  gpa: number | null;
  cumulativeGpa: number | null;
  totalGradePoints: number;
  creditsAttempted: number;
  creditsForGpa: number;
  creditsEarned: number;
  printedGpa: number | null;
  printedGpaText: string | null;
  printedCreditsEarned: number | null;
  resultKind?: 'regular' | 'resit';
  warnings: DiscrepancyWarning[];
  courses: EvaluatedCourseAttempt[];
}

export interface WeakCourseItem {
  courseCode: string;
  courseName: string;
  semesterLabel: string;
  creditValue: number;
  caMark: number | null;
  examMark: number | null;
  mark: number | null;
  maxScore: number | null;
  percentMark: number | null;
  grade: string;
  gradePoint: number | null;
  earnsCredit: boolean;
  reasons: string[];
}

export interface ResitAttemptDetail {
  resultId: string;
  academicYear: string;
  semester: string;
  semesterLabel: string;
  attemptNumber: number;
  caMark: number | null;
  examMark: number | null;
  mark: number | null;
  grade: string;
  gradePoint: number | null;
  earnsCredit: boolean;
  semesterGpa: number | null;
  cumulativeGpaAfter: number | null;
}

export interface ResitItem {
  courseCode: string;
  courseName: string;
  creditValue: number;
  kind: 'resit' | 'carry_over';
  lastSemesterLabel: string;
  latestGrade: string;
  latestMark: number | null;
  latestCaMark: number | null;
  latestExamMark: number | null;
  attemptCount: number;
  earnsCreditNow: boolean;
  effectiveStatus: ResitStatus;
  savedStatus: 'pending' | 'registered' | null;
  autoPassed: boolean;
  note: string | null;
  updatedAt: string | null;
  cumulativeGpaBeforePass: number | null;
  cumulativeGpaAfterLatest: number | null;
  gpaDelta: number | null;
  attempts: ResitAttemptDetail[];
}

export interface TargetGpaResult {
  possible: boolean;
  alreadyAchieved: boolean;
  neededGpa: number | null;
  neededQualityPoints: number | null;
  maxGpa: number;
  message: string;
}

export interface ScaleGpaReport {
  scale: GpaScaleConfig;
  maxGpa: number | null;
  retakePolicy: RetakePolicy;
  weakCourseThreshold: number;
  cumulativeGpa: number | null;
  totalGradePoints: number;
  cumulativeCreditsAttempted: number;
  cumulativeCreditsForGpa: number;
  cumulativeCreditsEarned: number;
  unmappedCourses: string[];
  semesters: SemesterGpaSummary[];
  courseMarks: Array<{
    courseCode: string;
    courseName: string;
    semesterLabel: string;
    mark: number | null;
    percentMark: number | null;
    maxScore: number | null;
    caMark: number | null;
    examMark: number | null;
    grade: string;
    earnsCredit: boolean;
    isWeak: boolean;
  }>;
  weakCourses: WeakCourseItem[];
  resits: ResitItem[];
  warnings: DiscrepancyWarning[];
}

export function isUngradedPlaceholder(entry: {
  grade: string;
  examMark: number | null;
  mark: number | null;
}): boolean {
  return entry.grade.trim() === '' && entry.examMark === null && entry.mark === null;
}

export function normalizeEarnsCreditMap(
  raw: Record<string, unknown> | null | undefined,
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw)) {
    const key = k.trim().toUpperCase();
    if (key && typeof v === 'boolean') {
      out[key] = v;
    }
  }
  return out;
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

export function getScaleMaxGpa(scale: GpaScaleConfig): number | null {
  const pts = Object.values(normalizeGradePointMap(scale.gradePoints));
  if (pts.length > 0) {
    return Math.max(...pts);
  }
  if (scale.scaleType === 'numeric' && scale.maxScore !== null && scale.maxScore > 0) {
    return scale.maxScore;
  }
  return null;
}

export function resolveGradePoint(
  entry: { grade: string; mark: number | null },
  scale: GpaScaleConfig,
): number | null {
  const gpMap = normalizeGradePointMap(scale.gradePoints);
  const cleanGrade = entry.grade.trim().toUpperCase();
  if (Object.keys(gpMap).length > 0 && cleanGrade in gpMap) {
    return gpMap[cleanGrade];
  }
  if (scale.scaleType === 'numeric' && entry.mark !== null && Number.isFinite(entry.mark)) {
    return entry.mark;
  }
  return null;
}

export function doesGradeEarnCredit(
  entry: { grade: string; mark: number | null },
  scale: GpaScaleConfig,
  gradePoint: number | null,
): boolean {
  const cleanGrade = entry.grade.trim().toUpperCase();
  const creditMap = normalizeEarnsCreditMap(scale.gradeEarnsCredit);
  if (cleanGrade in creditMap) {
    return creditMap[cleanGrade];
  }

  // Fallback rules when admin hasn't explicitly configured the letter in grade_earns_credit
  if (scale.scaleType === 'numeric' && scale.maxScore !== null && scale.maxScore > 0) {
    if (entry.mark !== null && Number.isFinite(entry.mark)) {
      return entry.mark / scale.maxScore >= 0.5;
    }
  }
  if (cleanGrade === 'F' || cleanGrade === 'D' || cleanGrade === 'FAIL' || cleanGrade === 'ABS') {
    return false;
  }
  if (gradePoint !== null && gradePoint === 0) {
    return false;
  }
  return true;
}

function semesterRank(semester: string): number {
  const s = semester.toLowerCase();
  if (/\b(first|1|i|one|fall|autumn)\b/.test(s)) return 1;
  if (/\b(second|2|ii|two|spring)\b/.test(s)) return 2;
  if (/\b(third|3|iii|three|summer|resit)\b/.test(s)) return 3;
  return 9;
}

function academicYearStart(year: string): number {
  const m = /(19|20)\d{2}/.exec(year);
  return m ? Number(m[0]) : 0;
}

export function sortVerifiedSemesters(semesters: VerifiedSemesterInput[]): VerifiedSemesterInput[] {
  return [...semesters].sort((a, b) => {
    const ya = academicYearStart(a.academicYear);
    const yb = academicYearStart(b.academicYear);
    if (ya !== yb) return ya - yb;
    const ra = semesterRank(a.semester);
    const rb = semesterRank(b.semester);
    if (ra !== rb) return ra - rb;
    const ka = a.resultKind === 'resit' ? 1 : 0;
    const kb = b.resultKind === 'resit' ? 1 : 0;
    if (ka !== kb) return ka - kb;
    const semCmp = a.semester.localeCompare(b.semester);
    if (semCmp !== 0) return semCmp;
    const da = a.verifiedAt ?? a.createdAt;
    const db = b.verifiedAt ?? b.createdAt;
    return da.localeCompare(db);
  });
}

/**
 * Pure weighted GPA helper.
 * Example: calculateWeightedGpa(34, 54.5) => 1.6 (54.5 / 34 = 1.6029 -> 1.60)
 */
export function calculateWeightedGpa(
  totalCredits: number,
  totalGradePoints: number,
): number | null {
  if (!Number.isFinite(totalCredits) || totalCredits <= 0) return null;
  if (!Number.isFinite(totalGradePoints)) return null;
  return round2(totalGradePoints / totalCredits);
}

/**
 * Computes required next-semester GPA to achieve target cumulative GPA.
 */
export function calculateTargetGpa(input: {
  currentCredits: number;
  currentGradePoints: number;
  targetGpa: number;
  nextSemesterCredits: number;
  maxGpa: number;
}): TargetGpaResult {
  const { currentCredits, currentGradePoints, targetGpa, nextSemesterCredits, maxGpa } = input;
  if (!Number.isFinite(maxGpa) || maxGpa <= 0) {
    return {
      possible: false,
      alreadyAchieved: false,
      neededGpa: null,
      neededQualityPoints: null,
      maxGpa: 0,
      message: 'This grading scale does not have a maximum GPA configured.',
    };
  }
  if (!Number.isFinite(nextSemesterCredits) || nextSemesterCredits <= 0) {
    return {
      possible: false,
      alreadyAchieved: false,
      neededGpa: null,
      neededQualityPoints: null,
      maxGpa,
      message: 'Next semester credits must be greater than 0.',
    };
  }
  if (!Number.isFinite(targetGpa) || targetGpa < 0) {
    return {
      possible: false,
      alreadyAchieved: false,
      neededGpa: null,
      neededQualityPoints: null,
      maxGpa,
      message: 'Target GPA cannot be negative.',
    };
  }
  if (targetGpa > maxGpa + 1e-6) {
    return {
      possible: false,
      alreadyAchieved: false,
      neededGpa: null,
      neededQualityPoints: null,
      maxGpa,
      message: `Impossible: target GPA (${targetGpa.toFixed(2)}) exceeds the scale maximum (${maxGpa.toFixed(2)}).`,
    };
  }

  const totalCreditsAfter = currentCredits + nextSemesterCredits;
  const neededQualityPoints = targetGpa * totalCreditsAfter - currentGradePoints;
  const rawNeededGpa = neededQualityPoints / nextSemesterCredits;

  if (rawNeededGpa > maxGpa + 1e-6) {
    return {
      possible: false,
      alreadyAchieved: false,
      neededGpa: round2(rawNeededGpa),
      neededQualityPoints: round2(neededQualityPoints),
      maxGpa,
      message: `Impossible: you would need a ${rawNeededGpa.toFixed(2)} GPA over ${nextSemesterCredits} credits, above the ${maxGpa.toFixed(2)} maximum.`,
    };
  }

  if (rawNeededGpa <= 0) {
    return {
      possible: true,
      alreadyAchieved: true,
      neededGpa: 0,
      neededQualityPoints: 0,
      maxGpa,
      message: `Target already secured! Even a 0.00 GPA over ${nextSemesterCredits} credits keeps you at or above ${targetGpa.toFixed(2)}.`,
    };
  }

  const needed = round2(rawNeededGpa);
  return {
    possible: true,
    alreadyAchieved: false,
    neededGpa: needed,
    neededQualityPoints: round2(neededQualityPoints),
    maxGpa,
    message: `You need a ${needed.toFixed(2)} GPA across ${nextSemesterCredits} credits next semester to reach ${targetGpa.toFixed(2)}.`,
  };
}

function summarizeAttempts(attempts: EvaluatedCourseAttempt[]): {
  creditsAttempted: number;
  creditsForGpa: number;
  creditsEarned: number;
  totalGradePoints: number;
  gpa: number | null;
} {
  let creditsAttempted = 0;
  let creditsForGpa = 0;
  let creditsEarned = 0;
  let totalGradePoints = 0;

  for (const a of attempts) {
    if (!Number.isFinite(a.creditValue) || a.creditValue <= 0) continue;
    creditsAttempted += a.creditValue;
    if (a.earnsCredit) {
      creditsEarned += a.creditValue;
    }
    if (a.qualityPoints !== null) {
      creditsForGpa += a.creditValue;
      totalGradePoints += a.qualityPoints;
    }
  }

  const roundedPoints = round2(totalGradePoints);
  const roundedAttempted = round2(creditsAttempted);
  const roundedForGpa = round2(creditsForGpa);
  const roundedEarned = round2(creditsEarned);

  return {
    creditsAttempted: roundedAttempted,
    creditsForGpa: roundedForGpa,
    creditsEarned: roundedEarned,
    totalGradePoints: roundedPoints,
    gpa: calculateWeightedGpa(roundedForGpa, roundedPoints),
  };
}

function selectEffectiveAttempts(
  allAttempts: EvaluatedCourseAttempt[],
  retakePolicy: RetakePolicy,
): EvaluatedCourseAttempt[] {
  if (retakePolicy === 'all_attempts') return allAttempts;
  // Attempts are already chronologically sorted.
  // Keep ALL printed rows belonging to the latest official result slip per course code,
  // so repeated course codes printed on the same slip both count toward credits and GPA.
  const latestResultIdByCode = new Map<string, string>();
  for (const attempt of allAttempts) {
    const code = attempt.courseCode.trim().toUpperCase();
    latestResultIdByCode.set(code, attempt.resultId);
  }
  return allAttempts.filter((attempt) => {
    const code = attempt.courseCode.trim().toUpperCase();
    return latestResultIdByCode.get(code) === attempt.resultId;
  });
}

export function buildScaleGpaReport(input: {
  scale: GpaScaleConfig;
  semesters: VerifiedSemesterInput[];
  retakePolicy: RetakePolicy;
  weakCourseThreshold: number;
  savedResitStatuses?: Record<
    string,
    {
      status: ResitStatus | 'pending' | 'registered';
      kind?: 'resit' | 'carry_over';
      note: string | null;
      updatedAt: string | null;
    }
  >;
  enrollmentKindByCourse?: Record<string, 'resit' | 'carry_over'>;
}): ScaleGpaReport {
  const { scale, retakePolicy, weakCourseThreshold } = input;
  const savedResits = input.savedResitStatuses ?? {};
  const enrollmentKinds = input.enrollmentKindByCourse ?? {};
  const maxGpa = getScaleMaxGpa(scale);
  const sortedSemesters = sortVerifiedSemesters(input.semesters);

  const allEvaluated: EvaluatedCourseAttempt[] = [];
  const unmappedSet = new Set<string>();
  const allWarnings: DiscrepancyWarning[] = [];
  const semesterSummaries: SemesterGpaSummary[] = [];

  for (let semIdx = 0; semIdx < sortedSemesters.length; semIdx += 1) {
    const sem = sortedSemesters[semIdx];
    const semesterLabel = `${sem.academicYear} · ${sem.semester}`;
    const evaluatedCourses: EvaluatedCourseAttempt[] = [];

    for (const g of sem.grades) {
      // Registered courses synced from Academics have empty exam/final/grade until results are posted.
      // Never let ungraded placeholder rows corrupt GPA, credits, weak courses, or resits.
      if (isUngradedPlaceholder(g)) {
        continue;
      }
      const cleanCode = g.courseCode.trim().toUpperCase();
      const cleanGrade = g.grade.trim().toUpperCase();
      const gp = resolveGradePoint({ grade: cleanGrade, mark: g.mark }, scale);
      if (gp === null) {
        unmappedSet.add(`${cleanCode} (${cleanGrade})`);
      }
      const qp = gp !== null && g.creditValue > 0 ? round2(g.creditValue * gp) : null;
      const earnsCredit = doesGradeEarnCredit({ grade: cleanGrade, mark: g.mark }, scale, gp);
      const percentMark =
        g.mark !== null && scale.maxScore !== null && scale.maxScore > 0
          ? round2((g.mark / scale.maxScore) * 100)
          : null;

      const weakReasons: string[] = [];
      if (!earnsCredit) {
        weakReasons.push('Does not earn credit');
      }
      if (percentMark !== null) {
        if (percentMark < weakCourseThreshold) {
          weakReasons.push(`Below ${weakCourseThreshold}% threshold`);
        }
      } else if (gp !== null && maxGpa !== null && maxGpa > 0) {
        const gpPct = (gp / maxGpa) * 100;
        if (gpPct < weakCourseThreshold) {
          weakReasons.push(`Below ${weakCourseThreshold}% threshold`);
        }
      }

      const attempt: EvaluatedCourseAttempt = {
        resultId: sem.resultId,
        institution: sem.institution,
        academicYear: sem.academicYear,
        semester: sem.semester,
        semesterLabel,
        courseCode: cleanCode,
        courseName: g.courseName,
        creditValue: g.creditValue,
        caMark: g.caMark,
        examMark: g.examMark,
        mark: g.mark,
        maxScore: scale.maxScore,
        percentMark,
        grade: cleanGrade,
        gradePoint: gp,
        qualityPoints: qp,
        earnsCredit,
        isWeak: weakReasons.length > 0,
        weakReasons,
        orderKey: `${String(semIdx).padStart(4, '0')}-${g.createdAt}`,
      };
      evaluatedCourses.push(attempt);
      allEvaluated.push(attempt);
    }

    const semStats = summarizeAttempts(evaluatedCourses);
    const effectiveSoFar = selectEffectiveAttempts(allEvaluated, retakePolicy);
    const cumSoFar = summarizeAttempts(effectiveSoFar);

    const semWarnings: DiscrepancyWarning[] = [];
    if (sem.printedGpa !== null && semStats.gpa !== null && Math.abs(semStats.gpa - sem.printedGpa) > 0.02) {
      const printedLabel = sem.printedGpaText?.trim() || sem.printedGpa.toFixed(2);
      semWarnings.push({
        code: 'GPA_MISMATCH',
        resultId: sem.resultId,
        semesterLabel,
        message: `${semesterLabel}: Calculated GPA (${semStats.gpa.toFixed(2)}) differs from printed GPA (${printedLabel}).`,
      });
    }
    if (
      sem.printedCreditsEarned !== null &&
      Math.abs(semStats.creditsEarned - sem.printedCreditsEarned) > 0.01
    ) {
      semWarnings.push({
        code: 'CREDITS_EARNED_MISMATCH',
        resultId: sem.resultId,
        semesterLabel,
        message: `${semesterLabel}: Calculated credits earned (${semStats.creditsEarned}) differs from printed credits earned (${sem.printedCreditsEarned}).`,
      });
    }
    allWarnings.push(...semWarnings);

    semesterSummaries.push({
      resultId: sem.resultId,
      institution: sem.institution,
      academicYear: sem.academicYear,
      semester: sem.semester,
      label: semesterLabel,
      gpa: semStats.gpa,
      cumulativeGpa: cumSoFar.gpa,
      totalGradePoints: semStats.totalGradePoints,
      creditsAttempted: semStats.creditsAttempted,
      creditsForGpa: semStats.creditsForGpa,
      creditsEarned: semStats.creditsEarned,
      printedGpa: sem.printedGpa,
      printedGpaText: sem.printedGpaText,
      printedCreditsEarned: sem.printedCreditsEarned,
      resultKind: sem.resultKind ?? 'regular',
      warnings: semWarnings,
      courses: evaluatedCourses,
    });
  }

  const effectiveCumulative = selectEffectiveAttempts(allEvaluated, retakePolicy);
  const cumStats = summarizeAttempts(effectiveCumulative);

  const courseMarks = allEvaluated.map((c) => ({
    courseCode: c.courseCode,
    courseName: c.courseName,
    semesterLabel: c.semesterLabel,
    mark: c.mark,
    percentMark: c.percentMark,
    maxScore: c.maxScore,
    caMark: c.caMark,
    examMark: c.examMark,
    grade: c.grade,
    earnsCredit: c.earnsCredit,
    isWeak: c.isWeak,
  }));

  // Build Resit Tracker & latest attempt map: group attempts by course code chronologically
  const byCode = new Map<string, EvaluatedCourseAttempt[]>();
  for (const c of allEvaluated) {
    const arr = byCode.get(c.courseCode) ?? [];
    arr.push(c);
    byCode.set(c.courseCode, arr);
  }

  // Once a course is passed on a later attempt (earnsCredit === true), remove its earlier
  // failed attempts from Weak Courses so it is treated as a normal passed course everywhere.
  // Keep only courses whose latest attempt is weak (and did not pass a prior failure).
  const weakCourses: WeakCourseItem[] = allEvaluated
    .filter((c) => {
      if (!c.isWeak) return false;
      const attempts = byCode.get(c.courseCode) ?? [];
      if (attempts.length === 0) return true;
      const latest = attempts[attempts.length - 1];
      const hadFailure = attempts.some((a) => !a.earnsCredit);
      if (hadFailure && latest.earnsCredit) {
        return false;
      }
      // Also avoid listing superseded weak attempts when a newer attempt exists
      const isLatestAttempt =
        latest.resultId === c.resultId && latest.orderKey === c.orderKey;
      return isLatestAttempt;
    })
    .map((c) => ({
      courseCode: c.courseCode,
      courseName: c.courseName,
      semesterLabel: c.semesterLabel,
      creditValue: c.creditValue,
      caMark: c.caMark,
      examMark: c.examMark,
      mark: c.mark,
      maxScore: c.maxScore,
      percentMark: c.percentMark,
      grade: c.grade,
      gradePoint: c.gradePoint,
      earnsCredit: c.earnsCredit,
      reasons: c.weakReasons,
    }));

  const semSummaryByResultId = new Map<string, SemesterGpaSummary>();
  for (const s of semesterSummaries) {
    semSummaryByResultId.set(s.resultId, s);
  }

  const resits: ResitItem[] = [];
  for (const [courseCode, attempts] of byCode.entries()) {
    const hadNoCreditAttempt = attempts.some((a) => !a.earnsCredit);
    if (!hadNoCreditAttempt) continue;
    const latest = attempts[attempts.length - 1];
    const saved = savedResits[courseCode] ?? null;
    const autoPassed = latest.earnsCredit;
    const nonPassedSavedStatus: 'pending' | 'registered' | null =
      saved?.status === 'registered' || saved?.status === 'pending' ? saved.status : null;
    const effectiveStatus: ResitStatus = autoPassed
      ? 'passed'
      : nonPassedSavedStatus ?? 'pending';

    const attemptDetails: ResitAttemptDetail[] = attempts.map((a, idx) => {
      const semInfo = semSummaryByResultId.get(a.resultId);
      return {
        resultId: a.resultId,
        academicYear: a.academicYear,
        semester: a.semester,
        semesterLabel: a.semesterLabel,
        attemptNumber: idx + 1,
        caMark: a.caMark,
        examMark: a.examMark,
        mark: a.mark,
        grade: a.grade,
        gradePoint: a.gradePoint,
        earnsCredit: a.earnsCredit,
        semesterGpa: semInfo?.gpa ?? null,
        cumulativeGpaAfter: semInfo?.cumulativeGpa ?? null,
      };
    });

    const withoutLatest = allEvaluated.filter(
      (e) => !(e.resultId === latest.resultId && e.orderKey === latest.orderKey),
    );
    const beforeLatestStats = summarizeAttempts(
      selectEffectiveAttempts(withoutLatest, retakePolicy),
    );
    const cumulativeGpaBeforePass = attempts.length >= 2 ? beforeLatestStats.gpa : null;
    const cumulativeGpaAfterLatest = attempts.length >= 2 ? cumStats.gpa : (attemptDetails[attemptDetails.length - 1]?.cumulativeGpaAfter ?? cumStats.gpa);
    const gpaDelta =
      attempts.length >= 2 &&
      cumulativeGpaBeforePass !== null &&
      cumulativeGpaAfterLatest !== null
        ? round2(cumulativeGpaAfterLatest - cumulativeGpaBeforePass)
        : null;

    resits.push({
      courseCode,
      courseName: latest.courseName,
      creditValue: latest.creditValue,
      kind: saved?.kind ?? enrollmentKinds[courseCode] ?? 'resit',
      lastSemesterLabel: latest.semesterLabel,
      latestGrade: latest.grade,
      latestMark: latest.mark,
      latestCaMark: latest.caMark,
      latestExamMark: latest.examMark,
      attemptCount: attempts.length,
      earnsCreditNow: latest.earnsCredit,
      effectiveStatus,
      savedStatus: nonPassedSavedStatus,
      autoPassed,
      note: saved?.note ?? null,
      updatedAt: saved?.updatedAt ?? null,
      cumulativeGpaBeforePass,
      cumulativeGpaAfterLatest,
      gpaDelta,
      attempts: attemptDetails,
    });
  }

  // Sort unresolved resits first, then passed
  const statusRank: Record<ResitStatus, number> = { pending: 0, registered: 1, passed: 2 };
  resits.sort((a, b) => {
    const r = statusRank[a.effectiveStatus] - statusRank[b.effectiveStatus];
    if (r !== 0) return r;
    return a.courseCode.localeCompare(b.courseCode);
  });

  return {
    scale,
    maxGpa,
    retakePolicy,
    weakCourseThreshold,
    cumulativeGpa: cumStats.gpa,
    totalGradePoints: cumStats.totalGradePoints,
    cumulativeCreditsAttempted: cumStats.creditsAttempted,
    cumulativeCreditsForGpa: cumStats.creditsForGpa,
    cumulativeCreditsEarned: cumStats.creditsEarned,
    unmappedCourses: Array.from(unmappedSet),
    semesters: semesterSummaries,
    courseMarks,
    weakCourses,
    resits,
    warnings: allWarnings,
  };
}

export interface ResitVerifyImpact {
  retakePolicy: RetakePolicy;
  gpaBefore: number | null;
  gpaAfter: number | null;
  gpaDelta: number | null;
  clearedCourses: string[];
  stillOpenCourses: string[];
}

export function summarizeResitVerifyImpact(
  before: ScaleGpaReport | null,
  after: ScaleGpaReport | null,
  retakePolicy: RetakePolicy,
  resitCourseCodes?: string[],
): ResitVerifyImpact {
  const gpaBefore = before?.cumulativeGpa ?? null;
  const gpaAfter = after?.cumulativeGpa ?? null;
  const gpaDelta =
    gpaBefore !== null && gpaAfter !== null ? round2(gpaAfter - gpaBefore) : null;

  const beforeStatus = new Map<string, ResitStatus>();
  for (const r of before?.resits ?? []) {
    beforeStatus.set(r.courseCode.trim().toUpperCase(), r.effectiveStatus);
  }
  const focusCodes = resitCourseCodes
    ? new Set(resitCourseCodes.map((c) => c.trim().toUpperCase()))
    : null;

  const clearedCourses: string[] = [];
  const stillOpenCourses: string[] = [];

  for (const r of after?.resits ?? []) {
    const code = r.courseCode.trim().toUpperCase();
    if (focusCodes && !focusCodes.has(code)) continue;
    const prev = beforeStatus.get(code);
    if (r.effectiveStatus === 'passed' && prev && prev !== 'passed') {
      clearedCourses.push(code);
    } else if (r.effectiveStatus !== 'passed') {
      stillOpenCourses.push(code);
    }
  }

  return {
    retakePolicy,
    gpaBefore,
    gpaAfter,
    gpaDelta,
    clearedCourses,
    stillOpenCourses,
  };
}
