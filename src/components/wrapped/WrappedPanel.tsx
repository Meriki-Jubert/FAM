import {
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  Lock,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent, type PointerEvent } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import { downloadWrappedCardImage, WRAPPED_PALETTES } from '../../lib/wrappedCanvas';
import type {
  StudentSummary,
  User,
  WrappedCardDTO,
  WrappedPeriodDTO,
  WrappedReportDTO,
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

type CanonicalSemester = 'First Semester' | 'Second Semester';
const TWO_SEMESTERS: readonly CanonicalSemester[] = ['First Semester', 'Second Semester'] as const;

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

interface WrappedPanelProps {
  currentUser: User;
  isPastYearView?: boolean;
  viewYear?: string;
  onOpenAcademics?: () => void;
}

export function WrappedPanel({
  currentUser,
  isPastYearView = false,
  viewYear,
  onOpenAcademics,
}: WrappedPanelProps) {
  const isAdmin = currentUser.role === 'admin';
  const canManagePeriods = isAdmin && !isPastYearView;
  const isStudent = currentUser.role === 'student';

  const [students, setStudents] = useState<StudentSummary[]>([]);
  const [selectedStudentId, setSelectedStudentId] = useState<string>('');
  const [availableAcademicYears, setAvailableAcademicYears] = useState<string[]>([]);
  const [periods, setPeriods] = useState<WrappedPeriodDTO[]>([]);
  const [selectedYear, setSelectedYear] = useState<string>('');
  const [selectedSemester, setSelectedSemester] = useState<CanonicalSemester>('First Semester');
  const [selectedPeriodId, setSelectedPeriodId] = useState<string>('');
  const [report, setReport] = useState<WrappedReportDTO | null>(null);
  const [previewEarly, setPreviewEarly] = useState(false);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [cardIndex, setCardIndex] = useState(0);
  const [savingImage, setSavingImage] = useState(false);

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

  // Swipe gesture tracking
  const dragStartXRef = useRef<number | null>(null);
  const [dragOffsetX, setDragOffsetX] = useState(0);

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
        const data = await apiRequest<WrappedApiResponse>(`/api/wrapped${qs ? `?${qs}` : ''}`);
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

  useEffect(() => {
    void loadWrapped();
  }, [loadWrapped]);

  const yearOptions = Array.from(
    new Set(
      [
        ...periods.map((p) => normalizeYearUi(p.academicYear)),
        ...availableAcademicYears.map((y) => normalizeYearUi(y)),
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

  const legacyPeriods = periods.filter(
    (p) => !normalizeYearUi(p.academicYear) || !canonicalSemUi(p.semesterName),
  );

  const cards = report?.cards ?? [];
  const activeCard: WrappedCardDTO | null = cards[cardIndex] ?? null;

  const goPrev = useCallback(() => {
    setCardIndex((idx) => Math.max(0, idx - 1));
  }, []);

  const goNext = useCallback(() => {
    setCardIndex((idx) => Math.min(Math.max(0, cards.length - 1), idx + 1));
  }, [cards.length]);

  useEffect(() => {
    if (cards.length <= 1) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      if (e.key === 'ArrowLeft') goPrev();
      if (e.key === 'ArrowRight') goNext();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cards.length, goNext, goPrev]);

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    dragStartXRef.current = e.clientX;
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (dragStartXRef.current === null) return;
    const dx = e.clientX - dragStartXRef.current;
    setDragOffsetX(Math.max(-96, Math.min(96, dx)));
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (dragStartXRef.current === null) return;
    const dx = e.clientX - dragStartXRef.current;
    dragStartXRef.current = null;
    setDragOffsetX(0);
    if (dx <= -48) goNext();
    else if (dx >= 48) goPrev();
  };

  const handleSaveImage = async () => {
    if (!activeCard) return;
    setSavingImage(true);
    setError(null);
    setNotice(null);
    try {
      await downloadWrappedCardImage(activeCard, cardIndex, cards.length);
      setNotice('Card image saved as PNG.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save card image.');
    } finally {
      setSavingImage(false);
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

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 pb-5 dark:border-slate-800">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Semester Wrapped
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            One wrapped per finished semester · 2 semesters per academic year · Africa/Douala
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
                void loadWrapped({ studentId: nextId, preview: previewEarly });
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

          {(yearOptions.length > 0 || (isPastYearView && Boolean(viewYear))) && (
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

          {canManagePeriods && selectedStudentId && (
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
      {canManagePeriods && showPeriodForm && (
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
      {canManagePeriods && activePeriod && (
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
        <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[minmax(0,440px)_1fr]">
          {/* Swipeable Story Deck */}
          <div className="mx-auto w-full max-w-[440px] space-y-4">
            {report?.isPreview && (
              <p className="text-center text-xs font-medium text-amber-700 dark:text-amber-400">
                Admin early preview · students unlock after {report.period.endDate}
              </p>
            )}

            <div
              role="region"
              aria-roledescription="carousel"
              aria-label="Semester Wrapped cards"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              className={`relative flex min-h-[540px] select-none flex-col justify-between overflow-hidden rounded-3xl bg-gradient-to-br p-7 text-white shadow-xl transition-transform duration-200 ${
                WRAPPED_PALETTES[activeCard.theme].tailwindGradient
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
                  {cards.map((c, idx) => (
                    <button
                      key={c.id}
                      type="button"
                      role="tab"
                      aria-selected={idx === cardIndex}
                      aria-label={`Card ${idx + 1}: ${c.kicker}`}
                      onClick={() => setCardIndex(idx)}
                      className="h-1.5 flex-1 rounded-full bg-white/25 transition-colors hover:bg-white/40"
                    >
                      <span
                        className={`block h-full rounded-full transition-opacity ${
                          idx <= cardIndex ? 'bg-white opacity-100' : 'opacity-0'
                        }`}
                      />
                    </button>
                  ))}
                </div>

                <div className="flex items-baseline justify-between gap-3">
                  <span
                    className={`text-xs font-semibold tracking-wide ${
                      WRAPPED_PALETTES[activeCard.theme].tailwindAccent
                    }`}
                  >
                    {activeCard.kicker}
                  </span>
                  <span className="truncate text-xs text-white/75">{activeCard.periodLabel}</span>
                </div>
              </div>

              {/* Card Body */}
              <div className="relative my-8 space-y-5">
                <h2 className="text-balance text-2xl font-bold leading-tight text-white">
                  {activeCard.title}
                </h2>

                <div className="flex flex-wrap items-baseline gap-2.5">
                  <span
                    className={`font-bold leading-none tracking-tight text-white ${
                      activeCard.type === 'intro' ||
                      activeCard.type === 'recap' ||
                      activeCard.type === 'favourite_time'
                        ? 'text-4xl sm:text-5xl'
                        : 'font-mono text-5xl tabular-nums sm:text-6xl'
                    }`}
                  >
                    {activeCard.heroValue}
                  </span>
                  {activeCard.heroUnit && (
                    <span
                      className={`text-xl font-semibold ${
                        WRAPPED_PALETTES[activeCard.theme].tailwindAccent
                      }`}
                    >
                      {activeCard.heroUnit}
                    </span>
                  )}
                </div>

                <p className="text-sm leading-relaxed text-white/85">{activeCard.subtitle}</p>

                {activeCard.bars && activeCard.bars.length > 0 && (
                  <div className="space-y-3 pt-2">
                    {activeCard.bars.map((bar) => (
                      <div key={bar.label} className="space-y-1">
                        <div className="flex items-baseline justify-between text-xs">
                          <span className="font-medium text-white">{bar.label}</span>
                          <span className="font-mono font-semibold text-white/90 tabular-nums">
                            {bar.valueLabel}
                          </span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-white/15">
                          <div
                            className="h-full rounded-full bg-white/90"
                            style={{ width: `${Math.min(100, Math.max(6, bar.percent))}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {activeCard.items && activeCard.items.length > 0 && (
                  <ul className="space-y-2 pt-1">
                    {activeCard.items.map((item) => (
                      <li
                        key={item}
                        className="rounded-xl border border-white/15 bg-white/10 px-3.5 py-2.5 text-sm font-medium text-white"
                      >
                        {item}
                      </li>
                    ))}
                  </ul>
                )}

                {activeCard.details.length > 0 && (
                  <div className="grid grid-cols-2 gap-3 pt-2">
                    {activeCard.details.map((d) => (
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
                  {activeCard.studentName} · {activeCard.dateRangeLabel}
                </span>
              </div>
            </div>

            {/* Deck Controls */}
            <div className="flex items-center justify-between gap-2">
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
                  {cardIndex + 1} / {cards.length}
                </span>
                <button
                  type="button"
                  onClick={goNext}
                  disabled={cardIndex >= cards.length - 1}
                  aria-label="Next card"
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-900 transition-colors hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
                >
                  <ChevronRight className="h-5 w-5" aria-hidden="true" />
                </button>
              </div>

              <button
                type="button"
                onClick={() => void handleSaveImage()}
                disabled={savingImage}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#0F2942] px-4 text-sm font-medium text-white whitespace-nowrap shrink-0 transition-colors hover:bg-[#163a5c] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                {savingImage ? 'Saving...' : 'Save card as image'}
              </button>
            </div>
          </div>

          {/* Desktop Chapter List */}
          <aside className="space-y-4">
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Highlights in this semester
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Swipe the card on mobile or use arrow keys on desktop. Cards without recorded data are skipped automatically.
            </p>
            <div className="divide-y divide-slate-200 border-y border-slate-200 dark:divide-slate-800 dark:border-slate-800">
              {cards.map((c, idx) => {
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
      ) : null}
    </div>
  );
}
