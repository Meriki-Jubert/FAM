import {
  AlertCircle,
  AlertTriangle,
  Calculator,
  CheckCircle2,
  FilePlus2,
  RefreshCw,
  RotateCcw,
  Save,
  TrendingUp,
  X,
} from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ApiError, apiRequest } from '../../lib/api';
import { consumePendingNotificationStudentId } from '../../lib/androidNotifications';
import { subscribeLiveEvent, subscribeLiveReconnect } from '../../lib/liveEvents';
import { cachedApiGet } from '../../lib/offlineSync';
import type {
  ResitItem,
  ScaleGpaReport,
  StudentGpaReport,
  StudentSummary,
  TargetGpaResult,
  User,
} from '../../types';

interface GpaPanelProps {
  currentUser: User;
  isPastYearView?: boolean;
  viewYear?: string;
  onYearsUpdated?: () => void;
}

function useIsDarkMode(): boolean {
  const [isDark, setIsDark] = useState(() =>
    typeof document !== 'undefined'
      ? document.documentElement.classList.contains('dark')
      : false,
  );

  useEffect(() => {
    const el = document.documentElement;
    const sync = () => setIsDark(el.classList.contains('dark'));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(el, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  return isDark;
}

function formatGpa(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value.toFixed(2);
}

function formatNum(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.?0+$/, '');
}

function shortenSemesterLabel(label: string): string {
  const parts = label.split('·').map((p) => p.trim());
  if (parts.length < 2) return label;
  const year = parts[0].replace(/20(\d{2})\s*[-/]\s*20(\d{2})/, '$1/$2');
  const sem = parts[1]
    .replace(/first\s*semester/i, 'Sem 1')
    .replace(/second\s*semester/i, 'Sem 2')
    .replace(/third\s*semester/i, 'Sem 3')
    .replace(/semester\s*/i, 'S');
  return `${year} ${sem}`;
}

export function GpaPanel({
  currentUser,
  isPastYearView = false,
  viewYear,
  onYearsUpdated,
}: GpaPanelProps) {
  const isDark = useIsDarkMode();
  const isStudent = currentUser.role === 'student';
  const canEditResits = isStudent && !isPastYearView;

  const [students, setStudents] = useState<StudentSummary[]>([]);
  const [selectedStudentId, setSelectedStudentId] = useState<string>('');
  const [thresholdInput, setThresholdInput] = useState<string>('');
  const [appliedThreshold, setAppliedThreshold] = useState<number | null>(null);
  const [report, setReport] = useState<StudentGpaReport | null>(null);
  const [activeScaleIndex, setActiveScaleIndex] = useState(0);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Target GPA calculator state
  const [targetGpaInput, setTargetGpaInput] = useState('');
  const [nextCreditsInput, setNextCreditsInput] = useState('30');
  const [targetResult, setTargetResult] = useState<TargetGpaResult | null>(null);
  const [targetError, setTargetError] = useState<string | null>(null);
  const [targetLoading, setTargetLoading] = useState(false);

  // Resit editing state (student only)
  const [savingCourse, setSavingCourse] = useState<string | null>(null);
  const [resitDrafts, setResitDrafts] = useState<
    Record<string, { status: 'pending' | 'registered'; note: string }>
  >({});
  const [resitFeedback, setResitFeedback] = useState<string | null>(null);

  // Record resit / carry-over result modal state (student only)
  const [showRecordModal, setShowRecordModal] = useState(false);
  const [recordLockedCourse, setRecordLockedCourse] = useState(false);
  const [recordCourseCode, setRecordCourseCode] = useState('');
  const [recordCourseName, setRecordCourseName] = useState('');
  const [recordCreditValue, setRecordCreditValue] = useState('3');
  const [recordAttemptType, setRecordAttemptType] = useState<'resit' | 'carry_over'>('resit');
  const [recordAcademicYear, setRecordAcademicYear] = useState('');
  const [recordSemester, setRecordSemester] = useState<'First Semester' | 'Second Semester'>('Second Semester');
  const [recordCaMark, setRecordCaMark] = useState('');
  const [recordExamMark, setRecordExamMark] = useState('');
  const [recordFinalMark, setRecordFinalMark] = useState('');
  const [recordGrade, setRecordGrade] = useState('');
  const [recordNote, setRecordNote] = useState('');
  const [recordPdfFile, setRecordPdfFile] = useState<File | null>(null);
  const [recordVerifyNow, setRecordVerifyNow] = useState(true);
  const [recordSubmitting, setRecordSubmitting] = useState(false);
  const [recordError, setRecordError] = useState<string | null>(null);

  const loadGpa = useCallback(
    async (studentIdOverride?: string, thresholdOverride?: number | null) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        const sid = studentIdOverride ?? selectedStudentId;
        if (!isStudent && sid) {
          params.set('studentId', sid);
        }
        const th = thresholdOverride !== undefined ? thresholdOverride : appliedThreshold;
        if (th !== null && Number.isFinite(th) && th >= 0 && th <= 100) {
          params.set('weakThreshold', String(th));
        }
        const qs = params.toString();
        const { data: res } = await cachedApiGet<{
          students: StudentSummary[];
          report: StudentGpaReport | null;
        }>(`/api/gpa${qs ? `?${qs}` : ''}`);

        setStudents(res.students);
        setReport(res.report);
        if (!isStudent && !sid && res.students.length > 0) {
          const pendingId = consumePendingNotificationStudentId();
          const validPending = pendingId && res.students.some((s) => s.id === pendingId);
          setSelectedStudentId(validPending ? pendingId : res.students[0].id);
        }
        if (res.report && thresholdInput === '') {
          setThresholdInput(String(res.report.weakCourseThreshold));
        }
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Unable to load GPA analytics.');
      } finally {
        setLoading(false);
      }
    },
    [isStudent, selectedStudentId, appliedThreshold, thresholdInput],
  );

  useEffect(() => {
    void loadGpa();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const unsubResults = subscribeLiveEvent('results:updated', () => {
      void loadGpa(selectedStudentId || undefined, appliedThreshold);
    });
    const unsubReconnect = subscribeLiveReconnect(() => {
      void loadGpa(selectedStudentId || undefined, appliedThreshold);
    });
    return () => {
      unsubResults();
      unsubReconnect();
    };
  }, [loadGpa, selectedStudentId, appliedThreshold]);

  const activeScale: ScaleGpaReport | null = useMemo(() => {
    if (!report || report.reports.length === 0) return null;
    const idx = Math.min(activeScaleIndex, report.reports.length - 1);
    return report.reports[idx];
  }, [report, activeScaleIndex]);

  useEffect(() => {
    if (!activeScale) {
      setResitDrafts({});
      return;
    }
    const next: Record<string, { status: 'pending' | 'registered'; note: string }> = {};
    for (const r of activeScale.resits) {
      next[r.courseCode] = {
        status: r.savedStatus === 'registered' ? 'registered' : 'pending',
        note: r.note ?? '',
      };
    }
    setResitDrafts(next);
    setTargetResult(null);
    setTargetError(null);
  }, [activeScale]);

  const handleStudentChange = (nextId: string) => {
    setSelectedStudentId(nextId);
    setActiveScaleIndex(0);
    setResitFeedback(null);
    void loadGpa(nextId, appliedThreshold);
  };

  const handleApplyThreshold = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = Number(thresholdInput);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
      setError('Weak course threshold must be between 0 and 100.');
      return;
    }
    setAppliedThreshold(parsed);
    void loadGpa(selectedStudentId || undefined, parsed);
  };

  const handleCalculateTarget = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!activeScale) return;
    setTargetError(null);
    setTargetResult(null);
    if (!activeScale.scale.id) {
      setTargetError('Ask admin to assign a grading scale.');
      return;
    }
    const maxGpa = activeScale.maxGpa;
    if (maxGpa === null || !Number.isFinite(maxGpa) || maxGpa <= 0) {
      setTargetError('This grading scale does not have a maximum GPA configured.');
      return;
    }
    const targetGpa = Number(targetGpaInput);
    const nextSemesterCredits = Number(nextCreditsInput);

    if (!Number.isFinite(targetGpa) || targetGpa < 0) {
      setTargetError('Enter a valid non-negative target GPA.');
      return;
    }
    if (!Number.isFinite(nextSemesterCredits) || nextSemesterCredits <= 0) {
      setTargetError('Next semester credits must be greater than 0.');
      return;
    }

    setTargetLoading(true);
    try {
      const res = await apiRequest<{ target: TargetGpaResult }>('/api/gpa/target', {
        method: 'POST',
        body: JSON.stringify({
          currentCredits: activeScale.cumulativeCreditsForGpa,
          currentGradePoints: activeScale.totalGradePoints,
          targetGpa,
          nextSemesterCredits,
          maxGpa,
        }),
      });
      setTargetResult(res.target);
    } catch (err) {
      setTargetError(err instanceof ApiError ? err.message : 'Unable to calculate target GPA.');
    } finally {
      setTargetLoading(false);
    }
  };

  const handleSaveResit = async (item: ResitItem) => {
    if (!canEditResits || item.autoPassed) return;
    const draft = resitDrafts[item.courseCode];
    if (!draft) return;
    setSavingCourse(item.courseCode);
    setResitFeedback(null);
    setError(null);
    try {
      await apiRequest(`/api/gpa/resits/${encodeURIComponent(item.courseCode)}`, {
        method: 'PUT',
        body: JSON.stringify({
          status: draft.status,
          note: draft.note.trim() || null,
        }),
      });
      setResitFeedback(`Updated resit status for ${item.courseCode}.`);
      await loadGpa(selectedStudentId || undefined, appliedThreshold);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update resit status.');
    } finally {
      setSavingCourse(null);
    }
  };

  const openRecordModal = (item?: ResitItem) => {
    const latestYear =
      activeScale?.semesters[activeScale.semesters.length - 1]?.academicYear ||
      `${new Date().getUTCFullYear() - 1}/${new Date().getUTCFullYear()}`;
    const defaultGrade =
      activeScale?.scale.scaleType === 'letter' && activeScale.scale.letterGrades.length > 0
        ? activeScale.scale.letterGrades[0]
        : '';

    setRecordError(null);
    setRecordLockedCourse(Boolean(item));
    setRecordCourseCode(item?.courseCode ?? '');
    setRecordCourseName(item?.courseName ?? '');
    setRecordCreditValue(item ? String(item.creditValue) : '3');
    setRecordAttemptType(item?.kind ?? 'resit');
    setRecordAcademicYear(latestYear);
    setRecordSemester(
      item?.lastSemesterLabel?.includes('First Semester') ? 'Second Semester' : 'First Semester',
    );
    setRecordCaMark('');
    setRecordExamMark('');
    setRecordFinalMark('');
    setRecordGrade(defaultGrade);
    setRecordNote(item?.note ?? '');
    setRecordPdfFile(null);
    setRecordVerifyNow(true);
    setShowRecordModal(true);
  };

  const handleRecordResitSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canEditResits) return;
    setRecordError(null);
    const code = recordCourseCode.trim().toUpperCase();
    if (!code || !/^[A-Z0-9 ._-]+$/.test(code)) {
      setRecordError('Enter a valid course code (letters, numbers, spaces, dots, hyphens).');
      return;
    }
    if (!recordAcademicYear.trim()) {
      setRecordError('Enter the academic year for this attempt (e.g. 2025/2026).');
      return;
    }
    if (!recordGrade.trim()) {
      setRecordError('Enter the grade for this attempt.');
      return;
    }
    if (recordPdfFile && recordPdfFile.size > 10 * 1024 * 1024) {
      setRecordError('PDF exceeds the maximum allowed size of 10 MB.');
      return;
    }

    setRecordSubmitting(true);
    try {
      const formData = new FormData();
      formData.append('attemptType', recordAttemptType);
      formData.append('academicYear', recordAcademicYear.trim());
      formData.append('semester', recordSemester);
      if (recordCourseName.trim()) formData.append('courseName', recordCourseName.trim());
      if (recordCreditValue.trim()) formData.append('creditValue', recordCreditValue.trim());
      if (recordCaMark.trim()) formData.append('caMark', recordCaMark.trim());
      if (recordExamMark.trim()) formData.append('examMark', recordExamMark.trim());
      if (recordFinalMark.trim()) formData.append('mark', recordFinalMark.trim());
      formData.append('grade', recordGrade.trim().toUpperCase());
      if (recordNote.trim()) formData.append('note', recordNote.trim());
      formData.append('verifyNow', recordVerifyNow ? 'true' : 'false');
      if (recordPdfFile) {
        formData.append('pdf', recordPdfFile);
      }

      const res = await apiRequest<{
        resultId: string;
        courseCode: string;
        academicYear: string;
        semester: string;
        attemptType: 'resit' | 'carry_over';
        verified: boolean;
        gpaBefore: number | null;
        gpaAfter: number | null;
        report: StudentGpaReport | null;
      }>(`/api/gpa/resits/${encodeURIComponent(code)}/record`, {
        method: 'POST',
        body: formData,
      });

      setShowRecordModal(false);
      if (res.report) {
        setReport(res.report);
      } else {
        await loadGpa(selectedStudentId || undefined, appliedThreshold);
      }
      onYearsUpdated?.();
      setResitFeedback(
        res.verified
          ? `Recorded ${res.attemptType === 'carry_over' ? 'carry-over' : 'resit'} result for ${res.courseCode} (${res.academicYear} · ${res.semester}). Cumulative GPA: ${formatGpa(res.gpaBefore)} → ${formatGpa(res.gpaAfter)}.`
          : `Saved unverified ${res.attemptType === 'carry_over' ? 'carry-over' : 'resit'} result for ${res.courseCode} (${res.academicYear} · ${res.semester}). Verify in Results to update GPA.`,
      );
    } catch (err) {
      setRecordError(err instanceof ApiError ? err.message : 'Could not record resit result.');
    } finally {
      setRecordSubmitting(false);
    }
  };

  const chartColors = useMemo(
    () => ({
      grid: isDark ? '#1e293b' : '#e2e8f0',
      axis: isDark ? '#94a3b8' : '#475569',
      tooltipBg: isDark ? '#0f172a' : '#ffffff',
      tooltipBorder: isDark ? '#334155' : '#cbd5e1',
      tooltipText: isDark ? '#f1f5f9' : '#0f172a',
      bar: isDark ? '#38bdf8' : '#0F2942',
      line: isDark ? '#34d399' : '#059669',
      printed: isDark ? '#fbbf24' : '#d97706',
      weak: isDark ? '#f87171' : '#dc2626',
      threshold: isDark ? '#fbbf24' : '#d97706',
    }),
    [isDark],
  );

  const semesterChartData = useMemo(() => {
    if (!activeScale) return [];
    return activeScale.semesters.map((s) => ({
      label: shortenSemesterLabel(s.label),
      fullLabel: s.label,
      semesterGpa: s.gpa,
      cumulativeGpa: s.cumulativeGpa,
      printedGpa: s.printedGpa,
    }));
  }, [activeScale]);

  const marksChartData = useMemo(() => {
    if (!activeScale) return [];
    const usesPercent = activeScale.scale.scaleType === 'numeric' && (activeScale.scale.maxScore ?? 0) > 0;
    return activeScale.courseMarks
      .filter((c) => (usesPercent ? c.percentMark !== null : c.mark !== null))
      .map((c) => ({
        name: c.courseCode,
        courseName: c.courseName,
        semesterLabel: c.semesterLabel,
        value: usesPercent ? c.percentMark : c.mark,
        rawMark: c.mark,
        maxScore: c.maxScore,
        caMark: c.caMark,
        examMark: c.examMark,
        grade: c.grade,
        isWeak: c.isWeak,
      }));
  }, [activeScale]);

  const hasNumericMarks = marksChartData.length > 0;
  const activeResitCount = activeScale
    ? activeScale.resits.filter((r) => r.effectiveStatus !== 'passed').length
    : 0;
  const hasAssignedScale = Boolean(activeScale?.scale.id);
  const canCalculateTarget = Boolean(
    activeScale &&
      hasAssignedScale &&
      activeScale.maxGpa !== null &&
      activeScale.maxGpa > 0,
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            GPA &amp; Academic Analytics
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Calculated from verified results{isPastYearView && viewYear ? ` up to ${viewYear}` : ' only'}, grouped separately per grading scale.
            {!isStudent || isPastYearView ? ' Read-only view.' : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isStudent && students.length > 0 && (
            <select
              aria-label="Select student"
              value={selectedStudentId}
              onChange={(e) => handleStudentChange(e.target.value)}
              className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              {students.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.displayName} (@{s.username})
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => void loadGpa()}
            disabled={loading}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {resitFeedback && (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-200"
        >
          {resitFeedback}
        </div>
      )}

      {loading && !report ? (
        <div className="space-y-4" aria-busy="true">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
            {[1, 2, 3, 4, 5].map((n) => (
              <div key={n} className="h-24 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/70" />
            ))}
          </div>
          <div className="h-72 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/70" />
        </div>
      ) : !isStudent && students.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
          No students are available to view yet.
          {currentUser.role === 'parent'
            ? ' Ask the administrator to link a student account to your profile.'
            : ' Create a student account under Users first.'}
        </div>
      ) : !report || report.reports.length === 0 || (isPastYearView && activeScale?.semesters.length === 0) ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              <TrendingUp className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {isPastYearView ? 'No records for this year' : 'No verified results yet'}
              </h2>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                {isPastYearView
                  ? `No verified semester results exist up to ${viewYear ?? 'this academic year'}.`
                  : (
                    <>
                      GPA, charts, weak courses, target calculator, and the resit tracker only include{' '}
                      <strong className="font-medium text-slate-900 dark:text-slate-100">verified</strong>{' '}
                      semester results.
                    </>
                  )}
              </p>
              {report && report.unverifiedResultCount > 0 && (
                <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">
                  {report.unverifiedResultCount} unverified result
                  {report.unverifiedResultCount === 1 ? '' : 's'} excluded until verified in the
                  Results tab.
                </p>
              )}
            </div>
          </div>
        </div>
      ) : activeScale ? (
        <>
          {/* Unverified notice & Scale switcher */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            {report.reports.length > 1 ? (
              <div
                className="flex flex-wrap gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1 dark:border-slate-800 dark:bg-slate-900"
                role="tablist"
                aria-label="Grading scales"
              >
                {report.reports.map((r, idx) => (
                  <button
                    key={r.scale.id ?? 'unassigned'}
                    type="button"
                    role="tab"
                    aria-selected={idx === activeScaleIndex}
                    onClick={() => setActiveScaleIndex(idx)}
                    className={`min-h-[40px] rounded-lg px-3.5 text-sm font-medium transition-colors ${
                      idx === activeScaleIndex
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {r.scale.name}
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-xs font-medium text-slate-600 dark:text-slate-400">
                Grading scale:{' '}
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  {activeScale.scale.name}
                </span>
                {activeScale.maxGpa !== null ? ` (max ${formatNum(activeScale.maxGpa)})` : ''} ·
                Retake policy:{' '}
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  {activeScale.retakePolicy === 'latest_attempt' ? 'Latest attempt' : 'All attempts'}
                </span>
              </p>
            )}

            {report.unverifiedResultCount > 0 && (
              <p className="text-xs text-amber-700 dark:text-amber-400">
                {report.unverifiedResultCount} unverified result
                {report.unverifiedResultCount === 1 ? '' : 's'} excluded
              </p>
            )}
          </div>

          {!hasAssignedScale && (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
            >
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400"
                aria-hidden="true"
              />
              <span>Ask admin to assign a grading scale to calculate GPA and use the target calculator.</span>
            </div>
          )}

          {/* KPI Summary Row */}
          <section
            aria-label="GPA summary"
            className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-5"
          >
            <div className="col-span-2 rounded-2xl border border-slate-200 bg-white p-5 sm:col-span-1 dark:border-slate-800 dark:bg-slate-900">
              <p className="text-xs text-slate-500 dark:text-slate-400">Cumulative GPA</p>
              <p className="mt-2 font-mono text-3xl font-bold text-[#0F2942] tabular-nums dark:text-blue-400">
                {formatGpa(activeScale.cumulativeGpa)}
              </p>
              <p className="mt-1 font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                {formatNum(activeScale.totalGradePoints)} pts / {formatNum(activeScale.cumulativeCreditsForGpa)} cr
              </p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <p className="text-xs text-slate-500 dark:text-slate-400">Credits attempted</p>
              <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                {formatNum(activeScale.cumulativeCreditsAttempted)}
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {activeScale.semesters.length} verified sem.
              </p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <p className="text-xs text-slate-500 dark:text-slate-400">Credits earned</p>
              <p className="mt-2 font-mono text-2xl font-semibold text-emerald-700 tabular-nums dark:text-emerald-400">
                {formatNum(activeScale.cumulativeCreditsEarned)}
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                By grade credit rules
              </p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <p className="text-xs text-slate-500 dark:text-slate-400">Weak courses</p>
              <p
                className={`mt-2 font-mono text-2xl font-semibold tabular-nums ${
                  activeScale.weakCourses.length > 0
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-slate-900 dark:text-slate-100'
                }`}
              >
                {activeScale.weakCourses.length}
              </p>
              <p className="mt-1 font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                &lt; {activeScale.weakCourseThreshold}% or no credit
              </p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <p className="text-xs text-slate-500 dark:text-slate-400">Active resits</p>
              <p
                className={`mt-2 font-mono text-2xl font-semibold tabular-nums ${
                  activeResitCount > 0
                    ? 'text-red-700 dark:text-red-400'
                    : 'text-slate-900 dark:text-slate-100'
                }`}
              >
                {activeResitCount}
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {activeScale.resits.length} tracked total
              </p>
            </div>
          </section>

          {/* Discrepancy warnings: printed vs calculated */}
          {activeScale.warnings.length > 0 && (
            <section
              aria-label="Printed versus calculated warnings"
              className="rounded-2xl border border-amber-200 bg-amber-50 p-4 dark:border-amber-900/60 dark:bg-amber-950/40"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle
                  className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400"
                  aria-hidden="true"
                />
                <div className="space-y-1 text-sm text-amber-900 dark:text-amber-200">
                  <p className="font-semibold">Printed vs calculated mismatch</p>
                  <ul className="list-disc space-y-0.5 pl-4 text-xs leading-relaxed">
                    {activeScale.warnings.map((w, i) => (
                      <li key={`${w.resultId}-${w.code}-${i}`}>{w.message}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </section>
          )}

          {activeScale.unmappedCourses.length > 0 && (
            <div className="rounded-2xl border border-slate-200 bg-slate-100 px-4 py-3 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
              Courses without grade-point mappings (excluded from GPA denominator):{' '}
              <span className="font-mono">{activeScale.unmappedCourses.join(', ')}</span>
            </div>
          )}

          {/* Charts */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* GPA per Semester */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <div className="mb-4">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  GPA per Semester
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Weighted semester GPA, cumulative trend, and printed transcript GPA.
                </p>
              </div>
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart
                    data={semesterChartData}
                    margin={{ top: 8, right: 12, left: -12, bottom: 4 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke={chartColors.grid} vertical={false} />
                    <XAxis
                      dataKey="label"
                      tick={{ fill: chartColors.axis, fontSize: 11 }}
                      tickLine={false}
                      axisLine={{ stroke: chartColors.grid }}
                    />
                    <YAxis
                      domain={[0, activeScale.maxGpa ?? 'auto']}
                      tick={{ fill: chartColors.axis, fontSize: 11 }}
                      tickLine={false}
                      axisLine={false}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: chartColors.tooltipBg,
                        borderColor: chartColors.tooltipBorder,
                        borderRadius: '0.75rem',
                        color: chartColors.tooltipText,
                        fontSize: '12px',
                      }}
                      formatter={(val: unknown, name: unknown) => [
                        typeof val === 'number' ? val.toFixed(2) : String(val ?? '—'),
                        String(name ?? ''),
                      ]}
                      labelFormatter={(_label, payload) =>
                        (payload?.[0]?.payload as { fullLabel?: string } | undefined)?.fullLabel ??
                        String(_label ?? '')
                      }
                    />
                    <Legend wrapperStyle={{ fontSize: '11px' }} />
                    <Bar
                      dataKey="semesterGpa"
                      name="Semester GPA"
                      fill={chartColors.bar}
                      radius={[6, 6, 0, 0]}
                      maxBarSize={42}
                    />
                    <Line
                      type="monotone"
                      dataKey="cumulativeGpa"
                      name="Cumulative GPA"
                      stroke={chartColors.line}
                      strokeWidth={2.5}
                      dot={{ r: 4 }}
                      connectNulls
                    />
                    {semesterChartData.some((d) => d.printedGpa !== null) && (
                      <Line
                        type="monotone"
                        dataKey="printedGpa"
                        name="Printed GPA"
                        stroke={chartColors.printed}
                        strokeWidth={2}
                        strokeDasharray="4 4"
                        dot={{ r: 4 }}
                        connectNulls
                      />
                    )}
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </section>

            {/* Marks per Course */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <div className="mb-4">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Marks per Course
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {activeScale.scale.scaleType === 'numeric'
                    ? 'Normalized percentage mark per verified course.'
                    : 'Recorded final mark per verified course.'}
                </p>
              </div>
              {hasNumericMarks ? (
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={marksChartData}
                      margin={{ top: 8, right: 12, left: -12, bottom: 12 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke={chartColors.grid} vertical={false} />
                      <XAxis
                        dataKey="name"
                        tick={{ fill: chartColors.axis, fontSize: 10 }}
                        tickLine={false}
                        axisLine={{ stroke: chartColors.grid }}
                        interval={0}
                        angle={marksChartData.length > 8 ? -35 : 0}
                        textAnchor={marksChartData.length > 8 ? 'end' : 'middle'}
                        height={marksChartData.length > 8 ? 48 : 28}
                      />
                      <YAxis
                        domain={[0, 100]}
                        tick={{ fill: chartColors.axis, fontSize: 11 }}
                        tickLine={false}
                        axisLine={false}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: chartColors.tooltipBg,
                          borderColor: chartColors.tooltipBorder,
                          borderRadius: '0.75rem',
                          color: chartColors.tooltipText,
                          fontSize: '12px',
                        }}
                        formatter={(val: unknown, _name: unknown, item: { payload?: { grade?: string; caMark?: number | null; examMark?: number | null } }) => {
                          const p = item?.payload;
                          const extra = [
                            p?.grade ? `Grade ${p.grade}` : '',
                            p?.caMark !== null && p?.caMark !== undefined ? `CA ${p.caMark}` : '',
                            p?.examMark !== null && p?.examMark !== undefined ? `Exam ${p.examMark}` : '',
                          ]
                            .filter(Boolean)
                            .join(' · ');
                          const label = typeof val === 'number' ? `${formatNum(val)}` : '—';
                          return [extra ? `${label} (${extra})` : label, 'Score'];
                        }}
                        labelFormatter={(_label, payload) => {
                          const p = payload?.[0]?.payload as { name?: string; courseName?: string; semesterLabel?: string } | undefined;
                          if (!p) return String(_label ?? '');
                          return `${p.name} — ${p.courseName} (${p.semesterLabel})`;
                        }}
                      />
                      <ReferenceLine
                        y={activeScale.weakCourseThreshold}
                        stroke={chartColors.threshold}
                        strokeDasharray="4 4"
                        label={{
                          value: `${activeScale.weakCourseThreshold}%`,
                          fill: chartColors.threshold,
                          fontSize: 10,
                          position: 'insideTopRight',
                        }}
                      />
                      <Bar dataKey="value" radius={[5, 5, 0, 0]} maxBarSize={36}>
                        {marksChartData.map((entry, idx) => (
                          <Cell
                            key={`${entry.name}-${idx}`}
                            fill={entry.isWeak ? chartColors.weak : chartColors.bar}
                          />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <div className="flex h-64 items-center justify-center rounded-xl border border-dashed border-slate-200 px-4 text-center text-sm text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  No numeric marks were entered on these verified results. Enter CA/Exam/Final
                  marks in Results to chart course scores.
                </div>
              )}
            </section>
          </div>

          {/* Semester Breakdown Table */}
          <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <div className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Semester Breakdown
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[680px] text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50/70 text-xs font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-400">
                    <th className="px-5 py-3">Semester</th>
                    <th className="px-3 py-3 text-right">Attempted</th>
                    <th className="px-3 py-3 text-right">Earned</th>
                    <th className="px-3 py-3 text-right">Grade Pts</th>
                    <th className="px-3 py-3 text-right">Sem GPA</th>
                    <th className="px-3 py-3 text-right">Cum. GPA</th>
                    <th className="px-5 py-3">Checks</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {activeScale.semesters.map((s) => (
                    <tr key={s.resultId} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                      <td className="px-5 py-3.5">
                        <p className="font-medium text-slate-900 dark:text-slate-100">{s.label}</p>
                        <p className="text-xs text-slate-500 dark:text-slate-400">{s.institution}</p>
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {formatNum(s.creditsAttempted)}
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                        {formatNum(s.creditsEarned)}
                        {s.printedCreditsEarned !== null && (
                          <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                            printed: {formatNum(s.printedCreditsEarned)}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {formatNum(s.totalGradePoints)}
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                        {formatGpa(s.gpa)}
                        {s.printedGpa !== null && (
                          <span className="block text-[11px] font-normal text-slate-500 dark:text-slate-400">
                            printed: {s.printedGpaText?.trim() || s.printedGpa.toFixed(2)}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-3.5 text-right font-mono font-semibold tabular-nums text-[#0F2942] dark:text-blue-400">
                        {formatGpa(s.cumulativeGpa)}
                      </td>
                      <td className="px-5 py-3.5">
                        {s.warnings.length > 0 ? (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 dark:text-amber-400">
                            <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                            {s.warnings.length} mismatch{s.warnings.length === 1 ? '' : 'es'}
                          </span>
                        ) : s.gpa === null ? (
                          <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                            Not calculated
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                            Matched
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Target GPA Calculator & Weak Courses */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Target GPA Calculator */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center gap-2">
                <Calculator className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Target GPA Calculator
                </h2>
              </div>
              {!hasAssignedScale ? (
                <p className="mt-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                  Ask admin to assign a grading scale
                </p>
              ) : !canCalculateTarget ? (
                <p className="mt-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-medium text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                  This grading scale does not have a maximum GPA configured.
                </p>
              ) : (
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  Uses {formatNum(activeScale.cumulativeCreditsForGpa)} GPA credits and{' '}
                  {formatNum(activeScale.totalGradePoints)} grade points on {activeScale.scale.name}
                  {activeScale.maxGpa !== null ? ` (max ${formatNum(activeScale.maxGpa)})` : ''}.
                </p>
              )}

              <form onSubmit={(e) => void handleCalculateTarget(e)} className="mt-4 space-y-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="gpa-target-input"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Target cumulative GPA
                    </label>
                    <input
                      id="gpa-target-input"
                      type="number"
                      step="0.01"
                      min="0"
                      required
                      disabled={!canCalculateTarget}
                      value={targetGpaInput}
                      onChange={(e) => setTargetGpaInput(e.target.value)}
                      placeholder={
                        activeScale.maxGpa !== null
                          ? `e.g. ${(activeScale.maxGpa * 0.75).toFixed(2)}`
                          : 'e.g. 3.00'
                      }
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 tabular-nums disabled:cursor-not-allowed disabled:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:disabled:bg-slate-900"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="gpa-next-credits"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Next semester credits
                    </label>
                    <input
                      id="gpa-next-credits"
                      type="number"
                      step="0.5"
                      min="0.5"
                      required
                      disabled={!canCalculateTarget}
                      value={nextCreditsInput}
                      onChange={(e) => setNextCreditsInput(e.target.value)}
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 tabular-nums disabled:cursor-not-allowed disabled:bg-slate-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:disabled:bg-slate-900"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={!canCalculateTarget || targetLoading}
                  className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-[#0F2942] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#173a5d] disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
                >
                  <Calculator className="h-4 w-4" aria-hidden="true" />
                  {targetLoading ? 'Calculating...' : 'Calculate GPA needed'}
                </button>
              </form>

              {targetError && (
                <p className="mt-3 text-xs font-medium text-red-700 dark:text-red-400">
                  {targetError}
                </p>
              )}

              {targetResult && (
                <div
                  role="status"
                  className={`mt-4 rounded-xl border p-4 text-sm ${
                    !targetResult.possible
                      ? 'border-red-200 bg-red-50 text-red-900 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200'
                      : targetResult.alreadyAchieved
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-200'
                        : 'border-slate-200 bg-slate-50 text-slate-900 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-100'
                  }`}
                >
                  <p className="font-semibold">
                    {!targetResult.possible
                      ? 'Impossible with current credits'
                      : targetResult.alreadyAchieved
                        ? 'Target already secured'
                        : `Required GPA: ${formatGpa(targetResult.neededGpa)}`}
                  </p>
                  <p className="mt-1 text-xs leading-relaxed opacity-90">{targetResult.message}</p>
                </div>
              )}
            </section>

            {/* Weak Courses with CA vs Exam Split */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Weak Courses ({activeScale.weakCourses.length})
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Failed (no credit) or below threshold, with CA vs Exam split.
                  </p>
                </div>
                <form
                  onSubmit={handleApplyThreshold}
                  className="flex items-center gap-2 shrink-0"
                >
                  <label htmlFor="weak-threshold" className="text-xs text-slate-500 dark:text-slate-400">
                    Min %
                  </label>
                  <input
                    id="weak-threshold"
                    type="number"
                    min="0"
                    max="100"
                    step="1"
                    value={thresholdInput}
                    onChange={(e) => setThresholdInput(e.target.value)}
                    className="min-h-[40px] w-16 rounded-xl border border-slate-300 bg-white px-2.5 text-center font-mono text-sm text-slate-900 tabular-nums dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                  <button
                    type="submit"
                    className="min-h-[40px] rounded-xl border border-slate-300 px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    Apply
                  </button>
                </form>
              </div>

              {activeScale.weakCourses.length === 0 ? (
                <p className="mt-4 rounded-xl border border-dashed border-slate-200 p-4 text-sm text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  No weak courses found at the {activeScale.weakCourseThreshold}% threshold.
                </p>
              ) : (
                <div className="mt-4 max-h-80 space-y-3 overflow-y-auto pr-1">
                  {activeScale.weakCourses.map((w, idx) => {
                    const ca = w.caMark ?? 0;
                    const exam = w.examMark ?? 0;
                    const splitTotal = ca + exam;
                    const hasSplit = w.caMark !== null || w.examMark !== null;
                    const caPct = hasSplit && splitTotal > 0 ? Math.round((ca / splitTotal) * 100) : 0;
                    const examPct = hasSplit && splitTotal > 0 ? 100 - caPct : 0;

                    return (
                      <article
                        key={`${w.courseCode}-${w.semesterLabel}-${idx}`}
                        className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-800"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                              <span className="font-mono">{w.courseCode}</span> · {w.courseName}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                              {w.semesterLabel} · {formatNum(w.creditValue)} cr ·{' '}
                              {w.reasons.join('; ')}
                            </p>
                          </div>
                          <span className="shrink-0 font-mono text-sm font-bold text-red-700 tabular-nums dark:text-red-400">
                            {w.grade}
                            {w.mark !== null ? ` (${formatNum(w.mark)})` : ''}
                          </span>
                        </div>

                        {hasSplit ? (
                          <div className="mt-2.5 space-y-1">
                            <div className="flex justify-between font-mono text-[11px] text-slate-600 tabular-nums dark:text-slate-400">
                              <span>CA: {w.caMark !== null ? formatNum(w.caMark) : '—'}</span>
                              <span>Exam: {w.examMark !== null ? formatNum(w.examMark) : '—'}</span>
                            </div>
                            {splitTotal > 0 && (
                              <div className="flex h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                                <div
                                  className="bg-sky-600 dark:bg-sky-400"
                                  style={{ width: `${caPct}%` }}
                                  title={`CA: ${formatNum(w.caMark)}`}
                                />
                                <div
                                  className="bg-amber-500 dark:bg-amber-400"
                                  style={{ width: `${examPct}%` }}
                                  title={`Exam: ${formatNum(w.examMark)}`}
                                />
                              </div>
                            )}
                          </div>
                        ) : (
                          <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">
                            CA / Exam split not recorded for this course.
                          </p>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          </div>

          {/* Resit Tracker */}
          {(() => {
            const openResits = activeScale.resits.filter((r) => r.effectiveStatus !== 'passed');
            const clearedResits = activeScale.resits.filter((r) => r.effectiveStatus === 'passed');
            const renderResitRow = (item: ResitItem) => {
              const draft = resitDrafts[item.courseCode] ?? {
                status: item.savedStatus === 'registered' ? 'registered' : 'pending',
                note: item.note ?? '',
              };
              const statusTone =
                item.effectiveStatus === 'passed'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : item.effectiveStatus === 'registered'
                    ? 'text-sky-700 dark:text-sky-400'
                    : 'text-amber-700 dark:text-amber-400';
              const hasGpaImpact =
                item.cumulativeGpaBeforePass !== null &&
                item.cumulativeGpaAfterLatest !== null &&
                item.gpaDelta !== null;

              return (
                <div
                  key={item.courseCode}
                  className="flex flex-col gap-4 px-5 py-4"
                >
                  <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                          <span className="font-mono">{item.courseCode}</span> · {item.courseName}
                        </p>
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                          {item.kind === 'carry_over' ? 'Carry-over' : 'Resit'}
                        </span>
                        <span className={`text-xs font-semibold capitalize ${statusTone}`}>
                          {item.effectiveStatus}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        Latest: {item.lastSemesterLabel} · Grade{' '}
                        <span className="font-mono font-medium text-slate-700 dark:text-slate-200">
                          {item.latestGrade}
                        </span>
                        {item.latestMark !== null ? ` (${formatNum(item.latestMark)})` : ''} ·{' '}
                        {formatNum(item.creditValue)} cr · {item.attemptCount} attempt
                        {item.attemptCount === 1 ? '' : 's'}
                      </p>
                      {hasGpaImpact && (
                        <p className="mt-1 font-mono text-xs text-slate-700 tabular-nums dark:text-slate-200">
                          GPA change: {formatGpa(item.cumulativeGpaBeforePass)} →{' '}
                          {formatGpa(item.cumulativeGpaAfterLatest)}{' '}
                          <span
                            className={
                              (item.gpaDelta ?? 0) > 0
                                ? 'font-semibold text-emerald-700 dark:text-emerald-400'
                                : (item.gpaDelta ?? 0) < 0
                                  ? 'font-semibold text-rose-700 dark:text-rose-400'
                                  : 'text-slate-500 dark:text-slate-400'
                            }
                          >
                            ({(item.gpaDelta ?? 0) >= 0 ? `+${formatGpa(item.gpaDelta)}` : formatGpa(item.gpaDelta)})
                          </span>
                        </p>
                      )}
                      {item.autoPassed && (
                        <p className="mt-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                          Cleared — verified retake earned credit (removed from Weak Courses & open list)
                        </p>
                      )}
                      {item.note && (
                        <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                          Note: {item.note}
                        </p>
                      )}
                    </div>

                    {canEditResits && !item.autoPassed && (
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <select
                          aria-label={`Resit status for ${item.courseCode}`}
                          value={draft.status}
                          onChange={(e) =>
                            setResitDrafts((prev) => ({
                              ...prev,
                              [item.courseCode]: {
                                ...draft,
                                status: e.target.value as 'pending' | 'registered',
                              },
                            }))
                          }
                          className="min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                        >
                          <option value="pending">Pending</option>
                          <option value="registered">Registered</option>
                        </select>
                        <input
                          type="text"
                          maxLength={240}
                          value={draft.note}
                          onChange={(e) =>
                            setResitDrafts((prev) => ({
                              ...prev,
                              [item.courseCode]: { ...draft, note: e.target.value },
                            }))
                          }
                          placeholder="Optional note"
                          className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 sm:w-44 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                        />
                        <button
                          type="button"
                          disabled={savingCourse === item.courseCode}
                          onClick={() => void handleSaveResit(item)}
                          className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:hover:bg-slate-800"
                        >
                          <Save className="h-4 w-4" aria-hidden="true" />
                          {savingCourse === item.courseCode ? 'Saving...' : 'Save'}
                        </button>
                        <button
                          type="button"
                          onClick={() => openRecordModal(item)}
                          className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl bg-[#0F2942] px-3.5 text-sm font-semibold text-white hover:bg-[#173a5d] dark:bg-blue-500 dark:text-slate-950"
                        >
                          <FilePlus2 className="h-4 w-4" aria-hidden="true" />
                          Record resit result
                        </button>
                      </div>
                    )}
                  </div>

                  {item.attempts.length > 0 && (
                    <div className="rounded-xl border border-slate-100 bg-slate-50/70 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/60">
                      <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                        Verified Attempt History
                      </p>
                      <div className="space-y-1.5">
                        {item.attempts.map((a) => (
                          <div
                            key={`${item.courseCode}-${a.resultId}-${a.attemptNumber}`}
                            className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-700 dark:text-slate-300"
                          >
                            <span>
                              <span className="font-semibold">Attempt {a.attemptNumber}</span> ·{' '}
                              {a.semesterLabel}
                            </span>
                            <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                              {a.caMark !== null ? `CA ${formatNum(a.caMark)} · ` : ''}
                              {a.examMark !== null ? `Exam ${formatNum(a.examMark)} · ` : ''}
                              {a.mark !== null ? `Final ${formatNum(a.mark)} · ` : ''}
                              Grade <strong className="text-slate-900 dark:text-slate-100">{a.grade}</strong>
                              {' · '}
                              <span
                                className={
                                  a.earnsCredit
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : 'text-amber-700 dark:text-amber-400'
                                }
                              >
                                {a.earnsCredit ? 'Earned credit' : 'No credit'}
                              </span>
                              {a.cumulativeGpaAfter !== null
                                ? ` · Cum GPA ${formatGpa(a.cumulativeGpaAfter)}`
                                : ''}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            };

            return (
              <div className="space-y-6">
                <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-4 dark:border-slate-800">
                    <div className="flex items-center gap-2">
                      <RotateCcw className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                      <div>
                        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                          Open Resit & Carry-over Tracker ({openResits.length})
                        </h2>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          Failed attempts stay open until a verified retake earns credit. Upload a resit PDF in Results or record below. Retake policy:{' '}
                          {activeScale.retakePolicy === 'latest_attempt'
                            ? 'Latest attempt counts toward cumulative GPA.'
                            : 'All attempts count toward cumulative GPA.'}
                        </p>
                      </div>
                    </div>
                    {canEditResits ? (
                      <button
                        type="button"
                        onClick={() => openRecordModal()}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#0F2942] px-3.5 text-xs font-semibold text-white hover:bg-[#173a5d] dark:bg-blue-500 dark:text-slate-950"
                      >
                        <FilePlus2 className="h-4 w-4" aria-hidden="true" />
                        Record resit result
                      </button>
                    ) : (
                      <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                        {isPastYearView ? 'Read-only (past year)' : 'Read-only (full attempt & GPA history)'}
                      </span>
                    )}
                  </div>

                  {resitFeedback && (
                    <div
                      role="status"
                      className="border-b border-emerald-200 bg-emerald-50/80 px-5 py-2.5 text-xs font-medium text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-200"
                    >
                      {resitFeedback}
                    </div>
                  )}

                  {openResits.length === 0 ? (
                    <div className="p-6 text-sm text-slate-500 dark:text-slate-400">
                      No open resits or carry-overs — every current failed course has been cleared.
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100 dark:divide-slate-800">
                      {openResits.map(renderResitRow)}
                    </div>
                  )}
                </section>

                {clearedResits.length > 0 && (
                  <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
                    <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-5 py-3.5 dark:border-slate-800">
                      <div className="flex items-center gap-2">
                        <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                        <div>
                          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                            Cleared Resit History ({clearedResits.length})
                          </h2>
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            Passed on a verified retake. Removed from Weak Courses and active resits; attempt history is kept for reference.
                          </p>
                        </div>
                      </div>
                    </div>
                    <div className="divide-y divide-slate-100 dark:divide-slate-800">
                      {clearedResits.map(renderResitRow)}
                    </div>
                  </section>
                )}
              </div>
            );
          })()}
        </>
      ) : null}

      {/* Record Resit / Carry-over Result Modal (student only) */}
      {showRecordModal && canEditResits && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-4 backdrop-blur-xs sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-labelledby="record-resit-title"
        >
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2
                  id="record-resit-title"
                  className="text-lg font-semibold text-slate-900 dark:text-slate-100"
                >
                  Record resit or carry-over result
                </h2>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  Keeps all earlier attempts on record and updates GPA under the active retake policy.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowRecordModal(false)}
                aria-label="Close modal"
                className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            {recordError && (
              <div
                role="alert"
                className="mt-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200"
              >
                {recordError}
              </div>
            )}

            <form onSubmit={(e) => void handleRecordResitSubmit(e)} className="mt-4 space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Course code *
                  </label>
                  <input
                    type="text"
                    required
                    readOnly={recordLockedCourse}
                    value={recordCourseCode}
                    onChange={(e) => setRecordCourseCode(e.target.value.toUpperCase())}
                    placeholder="e.g. MTH101"
                    className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 read-only:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:read-only:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Attempt type *
                  </label>
                  <select
                    value={recordAttemptType}
                    onChange={(e) => setRecordAttemptType(e.target.value as 'resit' | 'carry_over')}
                    className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  >
                    <option value="resit">Resit</option>
                    <option value="carry_over">Carry-over</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Academic year *
                  </label>
                  <input
                    type="text"
                    required
                    value={recordAcademicYear}
                    onChange={(e) => setRecordAcademicYear(e.target.value)}
                    placeholder="2025/2026"
                    className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Semester *
                  </label>
                  <select
                    value={recordSemester}
                    onChange={(e) =>
                      setRecordSemester(e.target.value as 'First Semester' | 'Second Semester')
                    }
                    className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  >
                    <option value="First Semester">First Semester</option>
                    <option value="Second Semester">Second Semester</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Course title
                  </label>
                  <input
                    type="text"
                    value={recordCourseName}
                    onChange={(e) => setRecordCourseName(e.target.value)}
                    placeholder="Calculus I"
                    className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Credit value
                  </label>
                  <input
                    type="number"
                    min="0.5"
                    step="0.5"
                    value={recordCreditValue}
                    onChange={(e) => setRecordCreditValue(e.target.value)}
                    className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    CA mark
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.5"
                    value={recordCaMark}
                    onChange={(e) => setRecordCaMark(e.target.value)}
                    placeholder="22"
                    className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Exam mark
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.5"
                    value={recordExamMark}
                    onChange={(e) => setRecordExamMark(e.target.value)}
                    placeholder="45"
                    className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Final mark
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.5"
                    value={recordFinalMark}
                    onChange={(e) => setRecordFinalMark(e.target.value)}
                    placeholder="67"
                    className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Grade *
                  </label>
                  {activeScale?.scale.scaleType === 'letter' &&
                  activeScale.scale.letterGrades.length > 0 ? (
                    <select
                      required
                      value={recordGrade}
                      onChange={(e) => setRecordGrade(e.target.value)}
                      className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    >
                      {activeScale.scale.letterGrades.map((g) => (
                        <option key={g} value={g}>
                          {g}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      required
                      value={recordGrade}
                      onChange={(e) => setRecordGrade(e.target.value.toUpperCase())}
                      placeholder="B"
                      className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  )}
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Optional note
                </label>
                <input
                  type="text"
                  maxLength={240}
                  value={recordNote}
                  onChange={(e) => setRecordNote(e.target.value)}
                  placeholder="e.g. Cleared in summer resit session"
                  className="min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Optional result slip PDF (max 10 MB)
                </label>
                <input
                  type="file"
                  accept="application/pdf,.pdf"
                  onChange={(e) => setRecordPdfFile(e.target.files?.[0] ?? null)}
                  className="block w-full text-xs text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-2 file:text-xs file:font-semibold file:text-slate-800 hover:file:bg-slate-200 dark:text-slate-400 dark:file:bg-slate-800 dark:file:text-slate-200"
                />
              </div>

              <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={recordVerifyNow}
                  onChange={(e) => setRecordVerifyNow(e.target.checked)}
                  className="h-4 w-4 rounded accent-[#0F2942] dark:accent-blue-500"
                />
                Verify this term result immediately and recalculate GPA
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowRecordModal(false)}
                  className="min-h-[42px] rounded-xl border border-slate-300 px-4 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={recordSubmitting}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-[#0F2942] px-5 text-sm font-semibold text-white hover:bg-[#173a5d] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950"
                >
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  {recordSubmitting ? 'Recording...' : 'Save result'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
