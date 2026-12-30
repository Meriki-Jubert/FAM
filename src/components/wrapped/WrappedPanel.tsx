import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  Download,
  Eye,
  Lock,
  Pause,
  Pencil,
  Play,
  Plus,
  Share2,
  Trash2,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent,
} from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import { cachedApiGet } from '../../lib/offlineSync';
import {
  downloadWrappedCardImage,
  downloadWrappedSummaryImage,
  WRAPPED_PALETTES,
} from '../../lib/wrappedCanvas';
import type {
  StudentSummary,
  User,
  WrappedCardDTO,
  WrappedCardType,
  WrappedPeriodDTO,
  WrappedReportDTO,
  YearlyWrappedReportDTO,
} from '../../types';

interface WrappedApiResponse {
  role: User['role'];
  timezone: string;
  students: StudentSummary[];
  selectedStudentId: string | null;
  availableAcademicYears?: string[];
  periods: WrappedPeriodDTO[];
  report: WrappedReportDTO | null;
}

interface YearlyWrappedApiResponse {
  role: User['role'];
  timezone: string;
  students: StudentSummary[];
  selectedStudentId: string | null;
  availableAcademicYears?: string[];
  report: YearlyWrappedReportDTO | null;
}

type CanonicalSemester = 'First Semester' | 'Second Semester';
type WrappedMode = 'semester' | 'yearly';
const TWO_SEMESTERS: readonly CanonicalSemester[] = ['First Semester', 'Second Semester'] as const;

const SANS_HERO_TYPES = new Set<WrappedCardType>([
  'intro',
  'recap',
  'favourite_time',
  'study_personality',
  'best_month',
  'sem_comparison',
  'quiz_topics',
  'resit_comebacks',
]);

const COUNTUP_TYPES = new Set<WrappedCardType>([
  'total_hours',
  'longest_session',
  'best_streak',
  'gpa',
  'year_gpa',
  'course_jump',
  'biggest_growth',
  'resit_comebacks',
  'resits_cleared',
  'quiz_topics',
  'self_comparison',
  'family_hours',
]);

function normalizeYearUi(raw: string | null | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  const full = /((?:19|20)\d{2})\s*[-/]\s*((?:19|20)\d{2})/.exec(trimmed);
  if (full) return `${full[1]}/${full[2]}`;
  const short = /((?:19|20)\d{2})\s*[-/]\s*(\d{2})(?!\d)/.exec(trimmed);
  if (short) {
    const start = Number(short[1]);
    let end = Math.floor(start / 100) * 100 + Number(short[2]);
    if (end < start) end += 100;
    return `${start}/${end}`;
  }
  const single = /((?:19|20)\d{2})/.exec(trimmed);
  if (single) {
    const start = Number(single[1]);
    return `${start}/${start + 1}`;
  }
  return trimmed;
}

function canonicalSemUi(raw: string | null | undefined): CanonicalSemester | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (/(^|\b)(second|2nd|sem(?:ester)?\s*2|s\s*2|ii|two|spring)(\b|$)/.test(s)) {
    return 'Second Semester';
  }
  if (/(^|\b)(first|1st|sem(?:ester)?\s*1|s\s*1|i|one|fall|autumn)(\b|$)/.test(s)) {
    return 'First Semester';
  }
  return null;
}

function defaultAcademicYearUi(): string {
  const y = new Date().getFullYear();
  return `${y - 1}/${y}`;
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return reduced;
}

function parseNumericHero(value: string): {
  prefix: string;
  target: number;
  decimals: number;
  suffix: string;
} | null {
  // Match leading optional '+' then integer/decimal then trailing unit (e.g. "3.45", "+34 pts", "12h", "45m", "7")
  // Leave compound strings like "12h 30m" or "3.20 → 3.55" as exact strings so we never scramble them
  const trimmed = value.trim();
  const m = /^(\+?)(\d+(?:\.\d+)?)\s*(pts|GP|GPA|h|m|%|d|crowns?|badges?)?$/.exec(trimmed);
  if (!m) return null;
  const numStr = m[2];
  const target = Number.parseFloat(numStr);
  if (!Number.isFinite(target) || target <= 0) return null;
  const decimals = numStr.includes('.') ? numStr.split('.')[1].length : 0;
  const suffixRaw = m[3] ?? '';
  const suffix = suffixRaw && trimmed.includes(` ${suffixRaw}`) ? ` ${suffixRaw}` : suffixRaw;
  return { prefix: m[1], target, decimals, suffix };
}

function CountUpHero({
  value,
  animate,
  cardKey,
}: {
  value: string;
  animate: boolean;
  cardKey: string;
}) {
  const parsed = useMemo(() => (animate ? parseNumericHero(value) : null), [animate, value]);
  const [display, setDisplay] = useState(value);

  useEffect(() => {
    if (!parsed) {
      setDisplay(value);
      return;
    }
    let rafId = 0;
    const duration = 620;
    const start = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      const current = parsed.target * eased;
      const formatted =
        parsed.decimals > 0
          ? current.toFixed(parsed.decimals)
          : String(Math.round(current));
      setDisplay(`${parsed.prefix}${formatted}${parsed.suffix}`);
      if (progress < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        setDisplay(value);
      }
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [cardKey, parsed, value]);

  return <>{display}</>;
}

interface WrappedPanelProps {
  currentUser: User;
  isPastYearView?: boolean;
  viewYear?: string;
  initialMode?: WrappedMode;
  onOpenAcademics?: () => void;
}

export function WrappedPanel({
  currentUser,
  isPastYearView = false,
  viewYear,
  initialMode = 'semester',
  onOpenAcademics,
}: WrappedPanelProps) {
  const isAdmin = currentUser.role === 'admin';
  const canManagePeriods = isAdmin && !isPastYearView;
  const isStudent = currentUser.role === 'student';
  const prefersReducedMotion = usePrefersReducedMotion();

  const [mode, setMode] = useState<WrappedMode>(initialMode);
  const [students, setStudents] = useState<StudentSummary[]>([]);
  const [selectedStudentId, setSelectedStudentId] = useState<string>('');
  const [availableAcademicYears, setAvailableAcademicYears] = useState<string[]>([]);
  const [periods, setPeriods] = useState<WrappedPeriodDTO[]>([]);
  const [selectedYear, setSelectedYear] = useState<string>('');
  const [selectedSemester, setSelectedSemester] = useState<CanonicalSemester>('First Semester');
  const [selectedPeriodId, setSelectedPeriodId] = useState<string>('');
  const [report, setReport] = useState<WrappedReportDTO | null>(null);
  const [yearlyReport, setYearlyReport] = useState<YearlyWrappedReportDTO | null>(null);
  const [previewEarly, setPreviewEarly] = useState(false);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [cardIndex, setCardIndex] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const [isHolding, setIsHolding] = useState(false);
  const [isTabHidden, setIsTabHidden] = useState(false);
  const [savingImage, setSavingImage] = useState(false);
  const [savingSummary, setSavingSummary] = useState(false);

  // Admin period form state
  const [showPeriodForm, setShowPeriodForm] = useState(false);
  const [editingPeriodId, setEditingPeriodId] = useState<string | null>(null);
  const [formLabel, setFormLabel] = useState('');
  const [formStartDate, setFormStartDate] = useState('');
  const [formEndDate, setFormEndDate] = useState('');
  const [formAcademicYear, setFormAcademicYear] = useState(defaultAcademicYearUi());
  const [formSemesterName, setFormSemesterName] = useState<CanonicalSemester>('First Semester');
  const [submittingPeriod, setSubmittingPeriod] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Swipe / tap / hold gesture tracking
  const dragStartXRef = useRef<number | null>(null);
  const holdTimerRef = useRef<number | null>(null);
  const heldLongRef = useRef(false);
  const [dragOffsetX, setDragOffsetX] = useState(0);

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  useEffect(() => {
    const onVisChange = () => setIsTabHidden(document.hidden);
    document.addEventListener('visibilitychange', onVisChange);
    return () => document.removeEventListener('visibilitychange', onVisChange);
  }, []);

  const loadWrapped = useCallback(
    async (opts?: {
      studentId?: string;
      periodId?: string;
      academicYear?: string;
      semester?: CanonicalSemester;
      preview?: boolean;
    }) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        const effectiveYear = opts?.academicYear ?? (isPastYearView && viewYear ? viewYear : undefined);
        if (!isStudent && opts?.studentId) params.set('studentId', opts.studentId);
        if (opts?.periodId) params.set('periodId', opts.periodId);
        else if (effectiveYear) {
          params.set('academicYear', effectiveYear);
          if (opts?.semester) params.set('semester', opts.semester);
        }
        if (canManagePeriods && opts?.preview) params.set('preview', '1');
        const qs = params.toString();
        const { data } = await cachedApiGet<WrappedApiResponse>(`/api/wrapped${qs ? `?${qs}` : ''}`);
        setStudents(data.students);
        setSelectedStudentId(data.selectedStudentId ?? '');
        setAvailableAcademicYears(data.availableAcademicYears ?? []);
        setPeriods(data.periods);
        setReport(data.report);

        const active = data.report?.period ?? null;
        if (isPastYearView && viewYear) {
          setSelectedYear(normalizeYearUi(viewYear));
          if (active) {
            setSelectedSemester(canonicalSemUi(active.semesterName) ?? 'First Semester');
            setSelectedPeriodId(active.id);
          } else {
            setSelectedSemester(opts?.semester ?? 'First Semester');
            setSelectedPeriodId('');
          }
        } else if (opts?.academicYear && opts?.semester && !active) {
          setSelectedYear(normalizeYearUi(opts.academicYear));
          setSelectedSemester(opts.semester);
          setSelectedPeriodId('');
        } else if (active) {
          setSelectedYear(normalizeYearUi(active.academicYear));
          setSelectedSemester(canonicalSemUi(active.semesterName) ?? 'First Semester');
          setSelectedPeriodId(active.id);
        } else {
          const fallback = data.periods[0] ?? null;
          setSelectedYear(
            normalizeYearUi(fallback?.academicYear) ||
              (data.availableAcademicYears?.[0] ? normalizeYearUi(data.availableAcademicYears[0]) : ''),
          );
          setSelectedSemester(canonicalSemUi(fallback?.semesterName) ?? 'First Semester');
          setSelectedPeriodId(fallback?.id ?? '');
        }
        setCardIndex(0);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Unable to load Semester Wrapped.');
      } finally {
        setLoading(false);
      }
    },
    [canManagePeriods, isPastYearView, isStudent, viewYear],
  );

  const loadYearlyWrapped = useCallback(
    async (opts?: { studentId?: string; academicYear?: string; preview?: boolean }) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        const effectiveYear =
          opts?.academicYear ??
          (isPastYearView && viewYear ? viewYear : selectedYear || undefined);
        if (!isStudent && opts?.studentId) params.set('studentId', opts.studentId);
        if (effectiveYear) params.set('academicYear', effectiveYear);
        if (canManagePeriods && opts?.preview) params.set('preview', '1');
        const qs = params.toString();
        const { data } = await cachedApiGet<YearlyWrappedApiResponse>(
          `/api/wrapped/yearly${qs ? `?${qs}` : ''}`,
        );
        setStudents(data.students);
        setSelectedStudentId(data.selectedStudentId ?? '');
        setAvailableAcademicYears(data.availableAcademicYears ?? []);
        setYearlyReport(data.report);
        if (data.report?.academicYear) {
          setSelectedYear(normalizeYearUi(data.report.academicYear));
        } else if (effectiveYear) {
          setSelectedYear(normalizeYearUi(effectiveYear));
        }
        setCardIndex(0);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Unable to load Yearly Wrapped.');
      } finally {
        setLoading(false);
      }
    },
    [canManagePeriods, isPastYearView, isStudent, selectedYear, viewYear],
  );

  useEffect(() => {
    if (mode === 'yearly') {
      void loadYearlyWrapped({ studentId: selectedStudentId || undefined, preview: previewEarly });
    } else {
      void loadWrapped({ studentId: selectedStudentId || undefined, preview: previewEarly });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, isPastYearView, viewYear]);

  const yearOptions = Array.from(
    new Set(
      [
        ...periods.map((p) => normalizeYearUi(p.academicYear)),
        ...availableAcademicYears.map((y) => normalizeYearUi(y)),
        ...(isPastYearView && viewYear ? [normalizeYearUi(viewYear)] : []),
      ].filter((y) => Boolean(y)),
    ),
  ).sort((a, b) => {
    const ya = Number((/^(\d{4})/.exec(a) ?? [])[1] ?? 0);
    const yb = Number((/^(\d{4})/.exec(b) ?? [])[1] ?? 0);
    return yb - ya;
  });

  const periodForSlot = (year: string, semester: CanonicalSemester): WrappedPeriodDTO | null => {
    const normYear = normalizeYearUi(year);
    if (!normYear) return null;
    return (
      periods.find(
        (p) =>
          normalizeYearUi(p.academicYear) === normYear &&
          canonicalSemUi(p.semesterName) === semester,
      ) ?? null
    );
  };

  const legacyPeriods =
    mode === 'semester'
      ? periods.filter(
          (p) => !normalizeYearUi(p.academicYear) || !canonicalSemUi(p.semesterName),
        )
      : [];

  const activeCards =
    mode === 'yearly' ? (yearlyReport?.cards ?? []) : (report?.cards ?? []);
  const activeCard: WrappedCardDTO | null = activeCards[cardIndex] ?? null;
  const activeDeckKey =
    mode === 'yearly'
      ? `yearly-${yearlyReport?.academicYear ?? ''}-${yearlyReport?.isPreview ? 'p' : 'l'}`
      : `sem-${report?.period.id ?? ''}-${report?.isPreview ? 'p' : 'l'}`;

  const isOnLastCard = cardIndex >= activeCards.length - 1;
  const autoAdvanceAllowed =
    !prefersReducedMotion && activeCards.length > 1 && !isOnLastCard && !isTabHidden;
  const effectivePaused = isPaused || isHolding || !autoAdvanceAllowed;

  const goPrev = useCallback(() => {
    setCardIndex((idx) => Math.max(0, idx - 1));
  }, []);

  const goNext = useCallback(() => {
    setCardIndex((idx) => Math.min(Math.max(0, activeCards.length - 1), idx + 1));
  }, [activeCards.length]);

  const handleProgressComplete = useCallback(() => {
    if (!effectivePaused && cardIndex < activeCards.length - 1) {
      setCardIndex((idx) => Math.min(activeCards.length - 1, idx + 1));
    }
  }, [activeCards.length, cardIndex, effectivePaused]);

  useEffect(() => {
    if (activeCards.length <= 1) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(target.tagName)) return;
      if (e.key === 'ArrowLeft') goPrev();
      else if (e.key === 'ArrowRight') goNext();
      else if (e.key === ' ' || e.code === 'Space') {
        e.preventDefault();
        setIsPaused((p) => !p);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeCards.length, goNext, goPrev]);

  const clearHoldTimer = () => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button, a')) return;
    dragStartXRef.current = e.clientX;
    heldLongRef.current = false;
    clearHoldTimer();
    holdTimerRef.current = window.setTimeout(() => {
      heldLongRef.current = true;
      setIsHolding(true);
    }, 180);
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (dragStartXRef.current === null) return;
    const dx = e.clientX - dragStartXRef.current;
    if (Math.abs(dx) > 12) {
      clearHoldTimer();
    }
    setDragOffsetX(Math.max(-96, Math.min(96, dx)));
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    clearHoldTimer();
    const wasHolding = heldLongRef.current;
    setIsHolding(false);
    heldLongRef.current = false;

    if (dragStartXRef.current === null) return;
    const dx = e.clientX - dragStartXRef.current;
    dragStartXRef.current = null;
    setDragOffsetX(0);

    if (dx <= -48) {
      goNext();
      return;
    }
    if (dx >= 48) {
      goPrev();
      return;
    }
    // Short tap on left/right side of card navigates
    if (!wasHolding && Math.abs(dx) < 10 && activeCards.length > 1) {
      const rect = e.currentTarget.getBoundingClientRect();
      const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
      if (relX < 0.35) goPrev();
      else goNext();
    }
  };

  const handlePointerLeaveOrCancel = () => {
    clearHoldTimer();
    heldLongRef.current = false;
    setIsHolding(false);
    dragStartXRef.current = null;
    setDragOffsetX(0);
  };

  useEffect(() => () => clearHoldTimer(), []);

  const handleSaveImage = async () => {
    if (!activeCard) return;
    setSavingImage(true);
    setError(null);
    setNotice(null);
    try {
      await downloadWrappedCardImage(activeCard, cardIndex, activeCards.length);
      setNotice('Card image saved as PNG.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save card image.');
    } finally {
      setSavingImage(false);
    }
  };

  const handleSaveSummaryImage = async () => {
    if (activeCards.length === 0 || !activeCard) return;
    setSavingSummary(true);
    setError(null);
    setNotice(null);
    try {
      await downloadWrappedSummaryImage({
        title: mode === 'yearly' ? 'Yearly Wrapped' : 'Semester Wrapped',
        periodLabel: activeCard.periodLabel,
        studentName: activeCard.studentName,
        dateRangeLabel: activeCard.dateRangeLabel,
        cards: activeCards,
      });
      setNotice('Shareable summary saved as PNG.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save shareable summary.');
    } finally {
      setSavingSummary(false);
    }
  };

  const openNewPeriodForm = (prefillYear?: string, prefillSem?: CanonicalSemester) => {
    const year = prefillYear || selectedYear || defaultAcademicYearUi();
    const sem = prefillSem || selectedSemester || 'First Semester';
    setEditingPeriodId(null);
    setFormAcademicYear(year);
    setFormSemesterName(sem);
    setFormLabel(`${sem} · ${year}`);
    setFormStartDate('');
    setFormEndDate('');
    setShowPeriodForm(true);
    setNotice(null);
    setError(null);
  };

  const openEditPeriodForm = (period: WrappedPeriodDTO) => {
    const year = normalizeYearUi(period.academicYear) || defaultAcademicYearUi();
    const sem = canonicalSemUi(period.semesterName) ?? 'First Semester';
    setEditingPeriodId(period.id);
    setFormLabel(period.label);
    setFormStartDate(period.startDate);
    setFormEndDate(period.endDate);
    setFormAcademicYear(year);
    setFormSemesterName(sem);
    setShowPeriodForm(true);
    setNotice(null);
    setError(null);
  };

  const handleSubmitPeriod = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedStudentId) return;
    const normYear = normalizeYearUi(formAcademicYear);
    if (!normYear) {
      setError('Enter an academic year like 2025/2026.');
      return;
    }
    setSubmittingPeriod(true);
    setError(null);
    setNotice(null);
    try {
      const payload = {
        label: formLabel.trim() || `${formSemesterName} · ${normYear}`,
        startDate: formStartDate,
        endDate: formEndDate,
        academicYear: normYear,
        semesterName: formSemesterName,
      };
      let savedId = editingPeriodId ?? '';
      if (editingPeriodId) {
        const res = await apiRequest<{ period: WrappedPeriodDTO }>(
          `/api/wrapped/periods/${editingPeriodId}`,
          {
            method: 'PUT',
            body: JSON.stringify(payload),
          },
        );
        savedId = res.period.id;
        setNotice('Semester dates updated.');
      } else {
        const res = await apiRequest<{ period: WrappedPeriodDTO }>('/api/wrapped/periods', {
          method: 'POST',
          body: JSON.stringify({ ...payload, studentId: selectedStudentId }),
        });
        savedId = res.period.id;
        setNotice('Semester period created.');
      }
      setShowPeriodForm(false);
      setEditingPeriodId(null);
      await loadWrapped({ studentId: selectedStudentId, periodId: savedId, preview: previewEarly });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save semester period.');
    } finally {
      setSubmittingPeriod(false);
    }
  };

  const handleDeletePeriod = async (periodId: string) => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/wrapped/periods/${periodId}`, { method: 'DELETE' });
      setConfirmDeleteId(null);
      setNotice('Semester period deleted.');
      await loadWrapped({ studentId: selectedStudentId, preview: previewEarly });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete semester period.');
    }
  };

  const handleSelectYear = (nextYear: string) => {
    setSelectedYear(nextYear);
    setPreviewEarly(false);
    setIsPaused(false);
    if (mode === 'yearly') {
      void loadYearlyWrapped({ studentId: selectedStudentId, academicYear: nextYear, preview: false });
      return;
    }
    const matching =
      periodForSlot(nextYear, selectedSemester) ??
      periodForSlot(nextYear, 'First Semester') ??
      periodForSlot(nextYear, 'Second Semester');
    if (matching) {
      const sem = canonicalSemUi(matching.semesterName) ?? 'First Semester';
      setSelectedSemester(sem);
      setSelectedPeriodId(matching.id);
      void loadWrapped({ studentId: selectedStudentId, periodId: matching.id, preview: false });
    } else {
      setSelectedPeriodId('');
      setReport(null);
      void loadWrapped({
        studentId: selectedStudentId,
        academicYear: nextYear,
        semester: selectedSemester,
        preview: false,
      });
    }
  };

  const handleSelectSemester = (nextSem: CanonicalSemester) => {
    setSelectedSemester(nextSem);
    setPreviewEarly(false);
    setIsPaused(false);
    const matching = periodForSlot(selectedYear, nextSem);
    if (matching) {
      setSelectedPeriodId(matching.id);
      void loadWrapped({ studentId: selectedStudentId, periodId: matching.id, preview: false });
    } else {
      setSelectedPeriodId('');
      setReport(null);
    }
  };

  const activePeriod = report?.period ?? periods.find((p) => p.id === selectedPeriodId) ?? null;

  const renderDeck = (opts: { isPreview: boolean; previewBannerText?: string }) => (
    <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[minmax(0,440px)_1fr]">
      {/* Interactive Story Deck */}
      <div className="mx-auto w-full max-w-[440px] space-y-4">
        {opts.isPreview && opts.previewBannerText && (
          <p className="text-center text-xs font-medium text-amber-700 dark:text-amber-400">
            {opts.previewBannerText}
          </p>
        )}

        <div
          role="region"
          aria-roledescription="carousel"
          aria-label={mode === 'yearly' ? 'Yearly Wrapped cards' : 'Semester Wrapped cards'}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerLeaveOrCancel}
          onPointerLeave={handlePointerLeaveOrCancel}
          className={`relative flex min-h-[540px] cursor-pointer select-none flex-col justify-between overflow-hidden rounded-3xl bg-gradient-to-br p-7 text-white shadow-xl transition-transform duration-200 ${
            WRAPPED_PALETTES[activeCard!.theme].tailwindGradient
          }`}
          style={{
            touchAction: 'pan-y',
            transform: dragOffsetX !== 0 ? `translateX(${dragOffsetX * 0.45}px)` : undefined,
          }}
        >
          {/* Subtle geometric accent rings */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full border border-white/15"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -bottom-24 -left-16 h-56 w-56 rounded-full bg-white/5"
          />

          {/* Progress bars + card kicker */}
          <div className="relative space-y-5">
            <div className="flex gap-1.5" role="tablist" aria-label="Jump to card">
              {activeCards.map((c, idx) => {
                const isPast = idx < cardIndex;
                const isCurrent = idx === cardIndex;
                return (
                  <button
                    key={c.id}
                    type="button"
                    role="tab"
                    aria-selected={isCurrent}
                    aria-label={`Card ${idx + 1}: ${c.kicker}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setCardIndex(idx);
                    }}
                    className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/25 transition-colors hover:bg-white/40"
                  >
                    {isPast && <span className="block h-full w-full rounded-full bg-white" />}
                    {isCurrent &&
                      (autoAdvanceAllowed ? (
                        <span
                          key={`${activeDeckKey}-${cardIndex}`}
                          onAnimationEnd={handleProgressComplete}
                          className={`wrapped-progress-active block h-full w-full rounded-full bg-white ${
                            effectivePaused ? 'wrapped-progress-paused' : ''
                          }`}
                        />
                      ) : (
                        <span className="block h-full w-full rounded-full bg-white" />
                      ))}
                  </button>
                );
              })}
            </div>

            <div className="flex items-baseline justify-between gap-3">
              <span
                className={`text-xs font-semibold tracking-wide ${
                  WRAPPED_PALETTES[activeCard!.theme].tailwindAccent
                }`}
              >
                {activeCard!.kicker}
              </span>
              <span className="truncate text-xs text-white/75">
                {activeCard!.periodLabel}
                {isHolding ? ' · Paused' : ''}
              </span>
            </div>
          </div>

          {/* Card Body */}
          <div
            key={`${activeDeckKey}-${activeCard!.id}`}
            className="wrapped-card-animate relative my-8 space-y-5"
          >
            <h2 className="text-balance text-2xl font-bold leading-tight text-white">
              {activeCard!.title}
            </h2>

            <div className="flex flex-wrap items-baseline gap-2.5">
              <span
                className={`font-bold leading-none tracking-tight text-white ${
                  SANS_HERO_TYPES.has(activeCard!.type)
                    ? 'text-4xl sm:text-5xl'
                    : 'font-mono text-5xl tabular-nums sm:text-6xl'
                }`}
              >
                <CountUpHero
                  value={activeCard!.heroValue}
                  animate={!prefersReducedMotion && COUNTUP_TYPES.has(activeCard!.type)}
                  cardKey={`${activeDeckKey}-${activeCard!.id}`}
                />
              </span>
              {activeCard!.heroUnit && (
                <span
                  className={`text-xl font-semibold ${
                    WRAPPED_PALETTES[activeCard!.theme].tailwindAccent
                  }`}
                >
                  {activeCard!.heroUnit}
                </span>
              )}
            </div>

            <p className="text-sm leading-relaxed text-white/85">{activeCard!.subtitle}</p>

            {activeCard!.bars && activeCard!.bars.length > 0 && (
              <div className="space-y-3 pt-2">
                {activeCard!.bars.map((bar, bIdx) => (
                  <div key={bar.label} className="space-y-1">
                    <div className="flex items-baseline justify-between text-xs">
                      <span className="font-medium text-white">{bar.label}</span>
                      <span className="font-mono font-semibold text-white/90 tabular-nums">
                        {bar.valueLabel}
                      </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-white/15">
                      <div
                        className="wrapped-bar-animate h-full rounded-full bg-white/90"
                        style={{
                          width: `${Math.min(100, Math.max(bar.percent > 0 ? 6 : 0, bar.percent))}%`,
                          animationDelay: `${bIdx * 90}ms`,
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}

            {activeCard!.items && activeCard!.items.length > 0 && (
              <ul className="space-y-2 pt-1">
                {activeCard!.items.map((item, iIdx) => (
                  <li
                    key={item}
                    style={{ animationDelay: `${iIdx * 75}ms` }}
                    className="wrapped-item-animate rounded-xl border border-white/15 bg-white/10 px-3.5 py-2.5 text-sm font-medium text-white"
                  >
                    {item}
                  </li>
                ))}
              </ul>
            )}

            {activeCard!.details.length > 0 && (
              <div className="grid grid-cols-2 gap-3 pt-2">
                {activeCard!.details.map((d) => (
                  <div
                    key={d.label}
                    className="rounded-2xl border border-white/15 bg-white/10 px-3.5 py-3"
                  >
                    <p className="text-[11px] font-medium text-white/75">{d.label}</p>
                    <p className="mt-1 truncate font-mono text-sm font-bold text-white tabular-nums">
                      {d.value}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Card Footer */}
          <div className="relative flex items-center justify-between border-t border-white/15 pt-4 text-xs text-white/75">
            <span className="font-bold text-white">FAMS</span>
            <span className="truncate pl-3">
              {activeCard!.studentName} · {activeCard!.dateRangeLabel}
            </span>
          </div>
        </div>

        {/* Deck Controls */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={goPrev}
              disabled={cardIndex === 0}
              aria-label="Previous card"
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-900 transition-colors hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
            >
              <ChevronLeft className="h-5 w-5" aria-hidden="true" />
            </button>
            <span className="min-w-[48px] text-center font-mono text-xs font-medium text-slate-600 tabular-nums dark:text-slate-400">
              {cardIndex + 1} / {activeCards.length}
            </span>
            <button
              type="button"
              onClick={goNext}
              disabled={cardIndex >= activeCards.length - 1}
              aria-label="Next card"
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-900 transition-colors hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
            >
              <ChevronRight className="h-5 w-5" aria-hidden="true" />
            </button>
            {!prefersReducedMotion && activeCards.length > 1 && (
              <button
                type="button"
                onClick={() => setIsPaused((p) => !p)}
                aria-label={isPaused ? 'Resume auto-advance' : 'Pause auto-advance'}
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-900 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
              >
                {isPaused ? (
                  <Play className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Pause className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleSaveImage()}
              disabled={savingImage}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 text-xs font-medium text-slate-900 whitespace-nowrap shrink-0 transition-colors hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              {savingImage ? 'Saving...' : 'Save card'}
            </button>
            <button
              type="button"
              onClick={() => void handleSaveSummaryImage()}
              disabled={savingSummary}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#0F2942] px-4 text-xs font-medium text-white whitespace-nowrap shrink-0 transition-colors hover:bg-[#163a5c] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
            >
              <Share2 className="h-4 w-4" aria-hidden="true" />
              {savingSummary ? 'Building...' : 'Share summary'}
            </button>
          </div>
        </div>

        <p className="text-center text-xs text-slate-500 dark:text-slate-400">
          Tap left or right · Hold to pause · Space &amp; arrow keys supported
        </p>
      </div>

      {/* Desktop Chapter List */}
      <aside className="space-y-4">
        <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          {mode === 'yearly' ? 'Highlights in this academic year' : 'Highlights in this semester'}
        </h3>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Stories advance automatically, or tap, swipe, and use arrow keys. Cards without real data are skipped automatically.
        </p>
        <div className="divide-y divide-slate-200 border-y border-slate-200 dark:divide-slate-800 dark:border-slate-800">
          {activeCards.map((c, idx) => {
            const active = idx === cardIndex;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => setCardIndex(idx)}
                className={`flex min-h-[56px] w-full items-center justify-between gap-4 px-3 py-3 text-left transition-colors ${
                  active
                    ? 'bg-slate-100 text-slate-900 dark:bg-slate-800/80 dark:text-slate-100'
                    : 'text-slate-700 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-900'
                }`}
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">{c.kicker}</p>
                  <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                    {c.title}
                  </p>
                </div>
                <span className="shrink-0 font-mono text-sm font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                  {c.heroValue}
                </span>
              </button>
            );
          })}
        </div>
      </aside>
    </div>
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 pb-5 dark:border-slate-800">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
              {mode === 'yearly' ? 'Yearly Wrapped' : 'Semester Wrapped'}
            </h1>
            <div
              role="tablist"
              aria-label="Wrapped view mode"
              className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1 dark:border-slate-700 dark:bg-slate-900"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'semester'}
                onClick={() => {
                  setPreviewEarly(false);
                  setIsPaused(false);
                  setMode('semester');
                }}
                className={`min-h-[36px] rounded-lg px-3.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                  mode === 'semester'
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                Semester
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'yearly'}
                onClick={() => {
                  setPreviewEarly(false);
                  setIsPaused(false);
                  setMode('yearly');
                }}
                className={`min-h-[36px] rounded-lg px-3.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                  mode === 'yearly'
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                Yearly
              </button>
            </div>
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {mode === 'yearly'
              ? 'Unlocks once both semesters have ended and both have verified results · Africa/Douala'
              : 'One wrapped per finished semester · 2 semesters per academic year · Africa/Douala'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isStudent && students.length > 0 && (
            <select
              aria-label="Select student"
              value={selectedStudentId}
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedStudentId(nextId);
                setShowPeriodForm(false);
                if (mode === 'yearly') {
                  void loadYearlyWrapped({
                    studentId: nextId,
                    academicYear: selectedYear || undefined,
                    preview: previewEarly,
                  });
                } else {
                  void loadWrapped({ studentId: nextId, preview: previewEarly });
                }
              }}
              className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            >
              {students.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.displayName}
                </option>
              ))}
            </select>
          )}

          {isPastYearView && viewYear ? (
            <select
              aria-label="Select academic year"
              disabled
              value={normalizeYearUi(viewYear)}
              className="min-h-[44px] rounded-xl border border-slate-300 bg-slate-100 px-3 text-sm font-medium text-slate-700 opacity-80 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
            >
              <option value={normalizeYearUi(viewYear)}>{normalizeYearUi(viewYear)}</option>
            </select>
          ) : (
            yearOptions.length > 0 && (
              <select
                aria-label="Select academic year"
                value={selectedYear}
                onChange={(e) => handleSelectYear(e.target.value)}
                className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm font-medium text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              >
                {yearOptions.map((year) => (
                  <option key={year} value={year}>
                    {year}
                  </option>
                ))}
              </select>
            )
          )}

          {mode === 'semester' && (yearOptions.length > 0 || (isPastYearView && Boolean(viewYear))) && (
            <select
              aria-label="Select semester"
              value={selectedSemester}
              onChange={(e) => handleSelectSemester(e.target.value as CanonicalSemester)}
              className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            >
              {TWO_SEMESTERS.map((sem) => {
                const slot = periodForSlot(selectedYear, sem);
                const suffix = !slot ? ' (no dates)' : slot.unlocked ? '' : ' (locked)';
                return (
                  <option key={sem} value={sem}>
                    {sem}
                    {suffix}
                  </option>
                );
              })}
            </select>
          )}

          {mode === 'semester' && canManagePeriods && selectedStudentId && (
            <button
              type="button"
              onClick={() => openNewPeriodForm()}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#0F2942] px-4 text-sm font-medium text-white whitespace-nowrap shrink-0 transition-colors hover:bg-[#163a5c] dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add semester
            </button>
          )}
        </div>
      </div>

      {/* Legacy selector only if old records exist without academicYear/semester metadata */}
      {legacyPeriods.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-2.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
          <span>Older semester entries missing Academic Year / Semester:</span>
          {legacyPeriods.map((lp) => (
            <button
              key={lp.id}
              type="button"
              onClick={() => {
                setSelectedPeriodId(lp.id);
                void loadWrapped({ studentId: selectedStudentId, periodId: lp.id, preview: previewEarly });
              }}
              className="rounded-lg border border-amber-300 bg-white px-2.5 py-1 font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-slate-900 dark:text-amber-200"
            >
              {lp.label}
            </button>
          ))}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200"
        >
          {error}
        </div>
      )}

      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
          {notice}
        </div>
      )}

      {/* Admin semester period editor */}
      {mode === 'semester' && canManagePeriods && showPeriodForm && (
        <form
          onSubmit={(e) => void handleSubmitPeriod(e)}
          className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {editingPeriodId ? 'Edit semester dates' : 'Add semester dates'}
            </h2>
            <button
              type="button"
              onClick={() => {
                setShowPeriodForm(false);
                setEditingPeriodId(null);
              }}
              className="min-h-[40px] rounded-lg px-3 text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Academic Year
              </span>
              <input
                required
                type="text"
                maxLength={32}
                placeholder="e.g. 2025/2026"
                value={formAcademicYear}
                onChange={(e) => {
                  const nextYear = e.target.value;
                  setFormAcademicYear(nextYear);
                  if (!editingPeriodId) {
                    const norm = normalizeYearUi(nextYear);
                    if (norm) setFormLabel(`${formSemesterName} · ${norm}`);
                  }
                }}
                className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Semester (2 per year)
              </span>
              <select
                required
                value={formSemesterName}
                onChange={(e) => {
                  const nextSem = e.target.value as CanonicalSemester;
                  setFormSemesterName(nextSem);
                  if (!editingPeriodId) {
                    const norm = normalizeYearUi(formAcademicYear) || formAcademicYear.trim();
                    setFormLabel(norm ? `${nextSem} · ${norm}` : nextSem);
                  }
                }}
                className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                <option value="First Semester">First Semester</option>
                <option value="Second Semester">Second Semester</option>
              </select>
            </label>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <label className="block space-y-1.5 sm:col-span-1">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Label</span>
              <input
                required
                type="text"
                maxLength={120}
                placeholder="e.g. First Semester · 2025/2026"
                value={formLabel}
                onChange={(e) => setFormLabel(e.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Start date
              </span>
              <input
                required
                type="date"
                value={formStartDate}
                onChange={(e) => setFormStartDate(e.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                End date (unlocks day after)
              </span>
              <input
                required
                type="date"
                value={formEndDate}
                onChange={(e) => setFormEndDate(e.target.value)}
                className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </label>
          </div>

          <div className="flex items-center justify-end gap-3 pt-1">
            <button
              type="submit"
              disabled={submittingPeriod}
              className="min-h-[44px] rounded-xl bg-[#0F2942] px-5 text-sm font-medium text-white disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950"
            >
              {submittingPeriod ? 'Saving...' : editingPeriodId ? 'Update dates' : 'Save semester'}
            </button>
          </div>
        </form>
      )}

      {/* Admin quick management strip for selected period */}
      {mode === 'semester' && canManagePeriods && activePeriod && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="min-w-0 text-slate-700 dark:text-slate-300">
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              {activePeriod.label}
            </span>
            {activePeriod.academicYear && activePeriod.semesterName && (
              <>
                <span className="mx-2 text-slate-400">·</span>
                <span className="text-xs text-slate-600 dark:text-slate-400">
                  {activePeriod.academicYear} ({activePeriod.semesterName})
                </span>
              </>
            )}
            <span className="mx-2 text-slate-400">·</span>
            <span className="font-mono text-xs tabular-nums">
              {activePeriod.startDate} to {activePeriod.endDate}
            </span>
            {!activePeriod.unlocked && (
              <>
                <span className="mx-2 text-slate-400">·</span>
                <span className="text-xs font-medium text-amber-700 dark:text-amber-400">
                  Locked for students ({activePeriod.daysUntilUnlock}d left)
                </span>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!activePeriod.unlocked && (
              <button
                type="button"
                onClick={() => {
                  const next = !previewEarly;
                  setPreviewEarly(next);
                  void loadWrapped({
                    studentId: selectedStudentId,
                    periodId: activePeriod.id,
                    preview: next,
                  });
                }}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-xs font-medium text-slate-800 whitespace-nowrap shrink-0 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                {previewEarly ? 'Hide early preview' : 'Preview early'}
              </button>
            )}
            <button
              type="button"
              onClick={() => openEditPeriodForm(activePeriod)}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-xs font-medium text-slate-800 whitespace-nowrap shrink-0 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
              Edit
            </button>
            {confirmDeleteId === activePeriod.id ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleDeletePeriod(activePeriod.id)}
                  className="min-h-[40px] rounded-xl bg-red-700 px-3 text-xs font-medium text-white whitespace-nowrap shrink-0 hover:bg-red-800"
                >
                  Confirm delete
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDeleteId(null)}
                  className="min-h-[40px] rounded-xl px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDeleteId(activePeriod.id)}
                aria-label="Delete semester period"
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-xs font-medium text-red-700 whitespace-nowrap shrink-0 hover:bg-red-50 dark:border-slate-700 dark:bg-slate-950 dark:text-red-400 dark:hover:bg-red-950/30"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Delete
              </button>
            )}
          </div>
        </div>
      )}

      {loading ? (
        <div className="mx-auto h-[520px] max-w-[420px] animate-pulse rounded-3xl bg-slate-200/80 dark:bg-slate-800/70" />
      ) : !isStudent && students.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
          {isAdmin
            ? 'No student accounts exist yet.'
            : 'No students are linked to your account yet.'}
        </div>
      ) : mode === 'yearly' ? (
        !yearlyReport ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center dark:border-slate-800 dark:bg-slate-900">
            <p className="text-base font-semibold text-slate-900 dark:text-slate-100">
              No academic years available yet
            </p>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              Set semester dates and verify results for both semesters to unlock Yearly Wrapped.
            </p>
          </div>
        ) : !yearlyReport.unlocked && !yearlyReport.isPreview ? (
          <div className="mx-auto max-w-xl rounded-3xl border border-slate-200 bg-white p-8 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-col items-center text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-[#0F2942] dark:bg-slate-800 dark:text-blue-400">
                <Lock className="h-5 w-5" aria-hidden="true" />
              </div>
              <h2 className="mt-4 text-xl font-bold text-slate-900 dark:text-slate-100">
                {yearlyReport.academicYear} Yearly Wrapped is locked
              </h2>
              <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
                Yearly Wrapped unlocks strictly once both semesters have ended and both have verified results.
              </p>
            </div>

            <ul className="mt-6 divide-y divide-slate-200 border-y border-slate-200 text-sm dark:divide-slate-800 dark:border-slate-800">
              {[
                {
                  label: `First Semester ended${yearlyReport.unlockStatus.sem1EndDate ? ` (${yearlyReport.unlockStatus.sem1EndDate})` : ''}`,
                  ok: yearlyReport.unlockStatus.sem1HasDates && yearlyReport.unlockStatus.sem1Ended,
                },
                {
                  label: 'First Semester verified results',
                  ok: yearlyReport.unlockStatus.sem1Verified,
                },
                {
                  label: `Second Semester ended${yearlyReport.unlockStatus.sem2EndDate ? ` (${yearlyReport.unlockStatus.sem2EndDate})` : ''}`,
                  ok: yearlyReport.unlockStatus.sem2HasDates && yearlyReport.unlockStatus.sem2Ended,
                },
                {
                  label: 'Second Semester verified results',
                  ok: yearlyReport.unlockStatus.sem2Verified,
                },
              ].map((item) => (
                <li key={item.label} className="flex items-center justify-between gap-3 py-3">
                  <span className="text-slate-800 dark:text-slate-200">{item.label}</span>
                  {item.ok ? (
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                      Ready
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                      <Circle className="h-4 w-4" aria-hidden="true" />
                      Pending
                    </span>
                  )}
                </li>
              ))}
            </ul>

            {canManagePeriods &&
              yearlyReport.unlockStatus.sem1HasDates &&
              yearlyReport.unlockStatus.sem2HasDates && (
                <div className="mt-6 text-center">
                  <button
                    type="button"
                    onClick={() => {
                      setPreviewEarly(true);
                      void loadYearlyWrapped({
                        studentId: selectedStudentId,
                        academicYear: yearlyReport.academicYear,
                        preview: true,
                      });
                    }}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#0F2942] px-5 text-sm font-medium text-white whitespace-nowrap shrink-0 hover:bg-[#163a5c] dark:bg-blue-500 dark:text-slate-950"
                  >
                    <Eye className="h-4 w-4" aria-hidden="true" />
                    Preview early as admin
                  </button>
                </div>
              )}
          </div>
        ) : !yearlyReport.hasAnyData ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center dark:border-slate-800 dark:bg-slate-900">
            <p className="text-base font-semibold text-slate-900 dark:text-slate-100">
              No highlights for {yearlyReport.academicYear}
            </p>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              No focus sessions or verified results could be combined for this academic year.
            </p>
          </div>
        ) : activeCard ? (
          renderDeck({
            isPreview: yearlyReport.isPreview,
            previewBannerText: `Admin early preview · students unlock after both semesters end & are verified`,
          })
        ) : null
      ) : periods.length === 0 && !selectedYear ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center dark:border-slate-800 dark:bg-slate-900">
          <p className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {isPastYearView ? 'No records for this year' : 'No semester dates configured yet'}
          </p>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            {isPastYearView
              ? `No Semester Wrapped records exist for ${viewYear ?? 'this academic year'}.`
              : canManagePeriods
                ? 'Use Add semester above to set the Academic Year, First/Second Semester, and start/end dates.'
                : 'Set your Academic Year, Active Semester, and Term Start / End Dates in Academics (or ask the administrator).'}
          </p>
          {isStudent && !isPastYearView && onOpenAcademics && (
            <button
              type="button"
              onClick={onOpenAcademics}
              className="mt-5 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#0F2942] px-5 text-sm font-medium text-white hover:bg-[#163a5c] dark:bg-blue-500 dark:text-slate-950"
            >
              Go to Academics to set term dates
            </button>
          )}
        </div>
      ) : !report && selectedYear ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center dark:border-slate-800 dark:bg-slate-900">
          <p className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {isPastYearView
              ? 'No records for this year'
              : `No dates set for ${selectedYear} · ${selectedSemester}`}
          </p>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            {isPastYearView
              ? `No finished semester dates or highlights were recorded for ${selectedYear} · ${selectedSemester}.`
              : isStudent
                ? 'Switch Active Semester & set Term Start / End Dates in Academics, or ask the administrator, to unlock this semester.'
                : 'Semester Wrapped unlocks strictly after a semester ends.'}
          </p>
          {canManagePeriods && (
            <button
              type="button"
              onClick={() => openNewPeriodForm(selectedYear, selectedSemester)}
              className="mt-5 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#0F2942] px-5 text-sm font-medium text-white hover:bg-[#163a5c] dark:bg-blue-500 dark:text-slate-950"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Set dates for {selectedSemester}
            </button>
          )}
          {isStudent && !isPastYearView && onOpenAcademics && (
            <button
              type="button"
              onClick={onOpenAcademics}
              className="mt-5 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#0F2942] px-5 text-sm font-medium text-white hover:bg-[#163a5c] dark:bg-blue-500 dark:text-slate-950"
            >
              Set {selectedSemester} dates in Academics
            </button>
          )}
        </div>
      ) : report && !report.unlocked && !report.isPreview ? (
        <div className="mx-auto max-w-lg rounded-3xl border border-slate-200 bg-white p-10 text-center dark:border-slate-800 dark:bg-slate-900">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-100 text-[#0F2942] dark:bg-slate-800 dark:text-blue-400">
            <Lock className="h-5 w-5" aria-hidden="true" />
          </div>
          <h2 className="mt-4 text-xl font-bold text-slate-900 dark:text-slate-100">
            {report.period.label} is still in progress
          </h2>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            Wrapped applies only to finished semesters. Unlocks after{' '}
            <span className="font-mono font-semibold text-slate-900 tabular-nums dark:text-slate-100">
              {report.period.endDate}
            </span>{' '}
            ({report.period.daysUntilUnlock} day{report.period.daysUntilUnlock === 1 ? '' : 's'} remaining, Africa/Douala).
          </p>
          {canManagePeriods && (
            <button
              type="button"
              onClick={() => {
                setPreviewEarly(true);
                void loadWrapped({
                  studentId: selectedStudentId,
                  periodId: report.period.id,
                  preview: true,
                });
              }}
              className="mt-6 inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#0F2942] px-5 text-sm font-medium text-white whitespace-nowrap shrink-0 hover:bg-[#163a5c] dark:bg-blue-500 dark:text-slate-950"
            >
              <Eye className="h-4 w-4" aria-hidden="true" />
              Preview early as admin
            </button>
          )}
        </div>
      ) : report && !report.hasAnyData ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center dark:border-slate-800 dark:bg-slate-900">
          <p className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {isPastYearView
              ? 'No records for this year'
              : `No highlights for ${report.period.academicYear ?? ''} ${report.period.semesterName ?? report.period.label}`}
          </p>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            No focus sessions ({report.period.startDate} to {report.period.endDate}) or verified graded results matching this exact semester were found.
          </p>
        </div>
      ) : activeCard ? (
        renderDeck({
          isPreview: Boolean(report?.isPreview),
          previewBannerText: report
            ? `Admin early preview · students unlock after ${report.period.endDate}`
            : undefined,
        })
      ) : null}
    </div>
  );
}
