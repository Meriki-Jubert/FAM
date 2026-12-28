import {
  AlertCircle,
  Battery,
  BatteryLow,
  BatteryMedium,
  CalendarDays,
  Check,
  CheckCircle2,
  Clock,
  Coffee,
  EyeOff,
  FileUp,
  HelpCircle,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import type {
  NaturalPlannerDraft,
  ParentPlannerViewDTO,
  PlannerDeadlineDTO,
  PlannerDeadlineKind,
  PlannerEnergyLevel,
  PlannerFixedCommitment,
  PlannerInsightsDTO,
  PlannerPlanItemDTO,
  PlannerRelaxationActivity,
  StudentPlannerViewDTO,
  StudentSummary,
  TimetableExamDraftRow,
  User,
} from '../../types';

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function daysUntilLabel(todayDate: string, dueDate: string): { text: string; urgent: boolean } {
  const f = /^(\d{4})-(\d{2})-(\d{2})$/.exec(todayDate);
  const t = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dueDate);
  if (!f || !t) return { text: dueDate, urgent: false };
  const diff = Math.round(
    (Date.UTC(Number(t[1]), Number(t[2]) - 1, Number(t[3])) -
      Date.UTC(Number(f[1]), Number(f[2]) - 1, Number(f[3]))) /
      (24 * 60 * 60 * 1000),
  );
  if (diff < 0) return { text: `${Math.abs(diff)}d overdue`, urgent: true };
  if (diff === 0) return { text: 'Due today', urgent: true };
  if (diff === 1) return { text: 'Tomorrow', urgent: true };
  return { text: `In ${diff} days`, urgent: diff <= 3 };
}

function itemTypeLabel(itemType: PlannerPlanItemDTO['itemType']): string {
  switch (itemType) {
    case 'study':
      return 'Study';
    case 'rest':
      return 'Rest';
    case 'break':
      return 'Break';
    default:
      return 'Relax';
  }
}

interface PlannerPanelProps {
  currentUser: User;
  onOpenFocus?: () => void;
  onOpenQuiz?: () => void;
}

export function PlannerPanel({ currentUser, onOpenFocus, onOpenQuiz }: PlannerPanelProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error' | 'warn'; text: string } | null>(null);

  const [students, setStudents] = useState<StudentSummary[]>([]);
  const [selectedStudentId, setSelectedStudentId] = useState<string>('');
  const [studentView, setStudentView] = useState<StudentPlannerViewDTO | null>(null);
  const [parentView, setParentView] = useState<ParentPlannerViewDTO | null>(null);

  // Student check-in form state
  const [isSchoolDay, setIsSchoolDay] = useState(true);
  const [returnTime, setReturnTime] = useState('15:30');
  const [energy, setEnergy] = useState<PlannerEnergyLevel>('ok');
  const [heavyDay, setHeavyDay] = useState(false);
  const [savingCheckin, setSavingCheckin] = useState(false);

  // Active sub-section for students
  const [activeSection, setActiveSection] = useState<'today' | 'exams' | 'settings'>('today');
  const [itemBusyId, setItemBusyId] = useState<string | null>(null);
  const [showSuppressed, setShowSuppressed] = useState(false);

  // Exams form state
  const [examCourseCode, setExamCourseCode] = useState('');
  const [examCourseName, setExamCourseName] = useState('');
  const [examKind, setExamKind] = useState<PlannerDeadlineKind>('exam');
  const [examTitle, setExamTitle] = useState('');
  const [examDueDate, setExamDueDate] = useState('');
  const [examNotes, setExamNotes] = useState('');
  const [savingExam, setSavingExam] = useState(false);

  // Routine settings state
  const [usualLeaveTime, setUsualLeaveTime] = useState('07:30');
  const [usualReturnTime, setUsualReturnTime] = useState('15:30');
  const [bedtime, setBedtime] = useState('22:00');
  const [commitments, setCommitments] = useState<PlannerFixedCommitment[]>([]);
  const [relaxActivities, setRelaxActivities] = useState<PlannerRelaxationActivity[]>([]);
  const [savingSettings, setSavingSettings] = useState(false);

  // New commitment inline inputs
  const [newCommitLabel, setNewCommitLabel] = useState('');
  const [newCommitDays, setNewCommitDays] = useState<number[]>([1, 3, 5]);
  const [newCommitStart, setNewCommitStart] = useState('17:00');
  const [newCommitEnd, setNewCommitEnd] = useState('18:30');

  // New relax activity inline inputs
  const [newRelaxLabel, setNewRelaxLabel] = useState('');
  const [newRelaxMinutes, setNewRelaxMinutes] = useState(25);

  // Phase 10b: Natural-language quick input ("I'm tired, test Friday")
  const [nlText, setNlText] = useState('');
  const [nlLoading, setNlLoading] = useState(false);
  const [nlDraft, setNlDraft] = useState<NaturalPlannerDraft | null>(null);
  const [nlProviderLabel, setNlProviderLabel] = useState<string | null>(null);
  const [nlConfirming, setNlConfirming] = useState(false);

  // Phase 10b: Cached short "why this plan" + topic suggestions
  const [insightsLoading, setInsightsLoading] = useState(false);
  const [insightsFallbackNote, setInsightsFallbackNote] = useState<string | null>(null);

  // Phase 10b: Exam timetable reader (photo or PDF with consent gate)
  const timetableInputRef = useRef<HTMLInputElement | null>(null);
  const [timetableFile, setTimetableFile] = useState<File | null>(null);
  const [timetableLoading, setTimetableLoading] = useState(false);
  const [timetableConsentPrompt, setTimetableConsentPrompt] = useState<{
    fileKind: 'image' | 'scanned_pdf';
    message: string;
  } | null>(null);
  const [timetableDrafts, setTimetableDrafts] = useState<TimetableExamDraftRow[]>([]);
  const [timetableProviderLabel, setTimetableProviderLabel] = useState<string | null>(null);
  const [timetableMetaNote, setTimetableMetaNote] = useState<string | null>(null);
  const [timetableSaving, setTimetableSaving] = useState(false);

  const loadPlanner = useCallback(async (studentIdOverride?: string) => {
    setLoading(true);
    setError(null);
    try {
      const targetId = studentIdOverride ?? selectedStudentId;
      const qs =
        currentUser.role !== 'student' && targetId
          ? `?studentId=${encodeURIComponent(targetId)}`
          : '';
      const res = await apiRequest<{
        role: User['role'];
        students: StudentSummary[];
        studentView: StudentPlannerViewDTO | null;
        parentView: ParentPlannerViewDTO | null;
      }>(`/api/planner${qs}`);

      setStudents(res.students ?? []);
      setStudentView(res.studentView);
      setParentView(res.parentView);

      if (currentUser.role !== 'student' && !targetId && res.students.length > 0) {
        setSelectedStudentId(res.students[0].id);
      }

      if (res.studentView) {
        const sv = res.studentView;
        setUsualLeaveTime(sv.settings.usualLeaveTime);
        setUsualReturnTime(sv.settings.usualReturnTime);
        setBedtime(sv.settings.bedtime);
        setCommitments(sv.settings.fixedCommitments);
        setRelaxActivities(sv.settings.relaxationActivities);

        setIsSchoolDay(sv.checkin?.isSchoolDay ?? sv.defaultIsSchoolDay);
        setReturnTime(sv.checkin?.returnTime ?? sv.settings.usualReturnTime);
        setEnergy(sv.checkin?.energy ?? 'ok');
        setHeavyDay(sv.checkin?.heavyDay ?? false);

        if (!examDueDate) {
          setExamDueDate(sv.todayDate);
        }
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load study planner.');
    } finally {
      setLoading(false);
    }
  }, [currentUser.role, examDueDate, selectedStudentId]);

  useEffect(() => {
    void loadPlanner();
  }, [loadPlanner]);

  const handleSaveCheckin = async (e: FormEvent) => {
    e.preventDefault();
    setSavingCheckin(true);
    setNotice(null);
    try {
      await apiRequest('/api/planner/checkin', {
        method: 'PUT',
        body: JSON.stringify({
          isSchoolDay,
          returnTime: isSchoolDay ? returnTime : null,
          energy,
          heavyDay,
        }),
      });
      setNotice({ tone: 'success', text: "Today's plan updated based on your check-in." });
      await loadPlanner();
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Could not save check-in.',
      });
    } finally {
      setSavingCheckin(false);
    }
  };

  const handleRegeneratePlan = async () => {
    setSavingCheckin(true);
    setNotice(null);
    try {
      await apiRequest('/api/planner/generate', { method: 'POST', body: '{}' });
      setNotice({ tone: 'success', text: "Today's study plan refreshed." });
      await loadPlanner();
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Could not refresh plan.',
      });
    } finally {
      setSavingCheckin(false);
    }
  };

  const handleItemAction = async (
    item: PlannerPlanItemDTO,
    action: 'accept' | 'postpone' | 'dismiss',
  ) => {
    setItemBusyId(item.id);
    setNotice(null);
    try {
      const res = await apiRequest<{
        item: PlannerPlanItemDTO;
        session?: { id: string; courseCode: string } | null;
        activeTimerConflict?: boolean;
      }>(`/api/planner/items/${item.id}/${action}`, { method: 'POST', body: '{}' });

      if (action === 'accept' && res.session) {
        setNotice({
          tone: 'success',
          text: `Focus timer started for ${res.session.courseCode}.`,
        });
        await loadPlanner();
        onOpenFocus?.();
        return;
      }
      if (action === 'accept' && res.activeTimerConflict) {
        setNotice({
          tone: 'warn',
          text: 'Block accepted, but another focus timer is already running. Stop it in Focus to start this course.',
        });
        await loadPlanner();
        return;
      }
      if (action === 'dismiss') {
        setNotice({
          tone: 'success',
          text: 'Item dismissed. Frequently dismissed suggestions will pause automatically.',
        });
      }
      await loadPlanner();
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Unable to update plan item.',
      });
    } finally {
      setItemBusyId(null);
    }
  };

  const handleRestoreSuppressed = async (subjectKey: string) => {
    try {
      await apiRequest('/api/planner/suppressed/restore', {
        method: 'POST',
        body: JSON.stringify({ subjectKey }),
      });
      setNotice({ tone: 'success', text: 'Suggestion restored for future plans.' });
      await loadPlanner();
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Could not restore suggestion.',
      });
    }
  };

  const handleAddExam = async (e: FormEvent) => {
    e.preventDefault();
    if (!examCourseCode.trim() || !examTitle.trim() || !examDueDate) {
      setNotice({ tone: 'error', text: 'Course, title, and due date are required.' });
      return;
    }
    setSavingExam(true);
    setNotice(null);
    try {
      await apiRequest('/api/planner/exams', {
        method: 'POST',
        body: JSON.stringify({
          courseCode: examCourseCode.trim().toUpperCase(),
          courseName: examCourseName.trim() || examCourseCode.trim().toUpperCase(),
          kind: examKind,
          title: examTitle.trim(),
          dueDate: examDueDate,
          notes: examNotes.trim() || null,
        }),
      });
      setExamTitle('');
      setExamNotes('');
      setNotice({ tone: 'success', text: 'Exam/assignment saved.' });
      await loadPlanner();
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Unable to save exam/assignment.',
      });
    } finally {
      setSavingExam(false);
    }
  };

  const handleToggleExamDone = async (d: PlannerDeadlineDTO) => {
    try {
      await apiRequest(`/api/planner/exams/${d.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isCompleted: !d.isCompleted }),
      });
      await loadPlanner();
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Unable to update item.',
      });
    }
  };

  const handleDeleteExam = async (id: string) => {
    try {
      await apiRequest(`/api/planner/exams/${id}`, { method: 'DELETE' });
      await loadPlanner();
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Unable to delete item.',
      });
    }
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    setNotice(null);
    try {
      await apiRequest('/api/planner/settings', {
        method: 'PUT',
        body: JSON.stringify({
          usualLeaveTime,
          usualReturnTime,
          bedtime,
          fixedCommitments: commitments,
          relaxationActivities: relaxActivities,
        }),
      });
      setNotice({ tone: 'success', text: 'Routine settings saved.' });
      await loadPlanner();
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Unable to save routine settings.',
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const addCommitment = () => {
    if (!newCommitLabel.trim() || newCommitDays.length === 0) return;
    setCommitments((prev) => [
      ...prev,
      {
        id: `c-${Date.now()}`,
        label: newCommitLabel.trim(),
        days: [...newCommitDays].sort(),
        startTime: newCommitStart,
        endTime: newCommitEnd,
      },
    ]);
    setNewCommitLabel('');
  };

  const addRelaxActivity = () => {
    if (!newRelaxLabel.trim()) return;
    setRelaxActivities((prev) => [
      ...prev,
      {
        id: `r-${Date.now()}`,
        label: newRelaxLabel.trim(),
        durationMinutes: Math.min(60, Math.max(10, Number(newRelaxMinutes) || 25)),
      },
    ]);
    setNewRelaxLabel('');
  };

  // Phase 10b handlers
  const handleParseNaturalText = async (e: FormEvent) => {
    e.preventDefault();
    if (!nlText.trim()) return;
    setNlLoading(true);
    setNotice(null);
    setNlDraft(null);
    setNlProviderLabel(null);
    try {
      const res = await apiRequest<{
        draft: NaturalPlannerDraft;
        provider: { name: string; model: string; usedFallback: boolean };
      }>('/api/planner/ai-draft', {
        method: 'POST',
        body: JSON.stringify({ text: nlText.trim() }),
      });
      setNlDraft(res.draft);
      setNlProviderLabel(
        `${res.provider.name} (${res.provider.model})${res.provider.usedFallback ? ' · backup' : ''}`,
      );
    } catch (err) {
      setNotice({
        tone: 'warn',
        text: err instanceof ApiError
          ? err.message
          : 'Could not read that update right now. You can use the form below instead.',
      });
    } finally {
      setNlLoading(false);
    }
  };

  const handleConfirmNaturalDraft = async () => {
    if (!nlDraft) return;
    setNlConfirming(true);
    setNotice(null);
    try {
      if (nlDraft.exams.length > 0) {
        const validExams = nlDraft.exams.map((ex) => ({
          courseCode: (ex.courseCode || 'GEN').trim().toUpperCase(),
          courseName: (ex.courseName || ex.courseCode || ex.title).trim(),
          kind: ex.kind,
          title: ex.title.trim(),
          dueDate: ex.dueDate,
          notes: ex.notes?.trim() || null,
        }));
        await apiRequest('/api/planner/exams/batch', {
          method: 'POST',
          body: JSON.stringify({ exams: validExams }),
        });
      }
      if (nlDraft.checkin) {
        const nextSchool = nlDraft.checkin.isSchoolDay ?? isSchoolDay;
        const nextReturn = nextSchool ? (nlDraft.checkin.returnTime ?? returnTime) : null;
        const nextEnergy = nlDraft.checkin.energy ?? energy;
        const nextHeavy = nlDraft.checkin.heavyDay ?? heavyDay;
        await apiRequest('/api/planner/checkin', {
          method: 'PUT',
          body: JSON.stringify({
            isSchoolDay: nextSchool,
            returnTime: nextReturn,
            energy: nextEnergy,
            heavyDay: nextHeavy,
          }),
        });
      }
      setNlDraft(null);
      setNlText('');
      setNlProviderLabel(null);
      setNotice({ tone: 'success', text: 'Confirmed and saved to your planner.' });
      await loadPlanner();
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Unable to save draft items.',
      });
    } finally {
      setNlConfirming(false);
    }
  };

  const handleFetchPlannerInsights = async (refresh = false) => {
    setInsightsLoading(true);
    setInsightsFallbackNote(null);
    try {
      const res = await apiRequest<{ insights: PlannerInsightsDTO }>('/api/planner/ai-insights', {
        method: 'POST',
        body: JSON.stringify({ refresh }),
      });
      if (res.insights.fallbackReason) {
        setInsightsFallbackNote(res.insights.fallbackReason);
      }
      await loadPlanner();
    } catch (err) {
      setInsightsFallbackNote(
        err instanceof ApiError ? err.message : 'AI tips unavailable — local plan still works.',
      );
    } finally {
      setInsightsLoading(false);
    }
  };

  const runTimetableUpload = async (file: File, consentConfirmed: boolean) => {
    setTimetableLoading(true);
    setNotice(null);
    setTimetableConsentPrompt(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      if (consentConfirmed) fd.append('consentConfirmed', 'true');
      const res = await apiRequest<{
        requiresConsent: boolean;
        fileKind?: 'image' | 'scanned_pdf';
        message?: string;
        exams?: TimetableExamDraftRow[];
        notes?: string | null;
        cached?: boolean;
        redactionCount?: number;
        provider?: { name: string; model: string; usedFallback: boolean };
      }>('/api/planner/timetable/read', {
        method: 'POST',
        body: fd,
      });

      if (res.requiresConsent && res.fileKind) {
        setTimetableConsentPrompt({
          fileKind: res.fileKind,
          message: res.message || 'This file may contain names. Confirm before sending to AI.',
        });
        return;
      }

      setTimetableDrafts(res.exams ?? []);
      if (res.provider) {
        setTimetableProviderLabel(
          `${res.provider.name} (${res.provider.model})${res.provider.usedFallback ? ' · backup' : ''}`,
        );
      }
      const notes: string[] = [];
      if (res.cached) notes.push('Loaded from cache');
      if (res.redactionCount && res.redactionCount > 0) {
        notes.push(`${res.redactionCount} personal identifier${res.redactionCount === 1 ? '' : 's'} removed`);
      }
      if (res.notes) notes.push(res.notes);
      setTimetableMetaNote(notes.join(' · ') || null);

      if ((res.exams ?? []).length === 0) {
        setNotice({ tone: 'warn', text: 'No exam rows were found in that file. Add exams manually.' });
      } else {
        setNotice({
          tone: 'success',
          text: `Found ${res.exams!.length} exam row${res.exams!.length === 1 ? '' : 's'}. Review, edit, and confirm below.`,
        });
      }
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Unable to read timetable file.',
      });
    } finally {
      setTimetableLoading(false);
    }
  };

  const handleTimetableFileSelected = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setTimetableFile(file);
    setTimetableDrafts([]);
    setTimetableProviderLabel(null);
    setTimetableMetaNote(null);
    await runTimetableUpload(file, false);
    if (timetableInputRef.current) timetableInputRef.current.value = '';
  };

  const handleSaveTimetableDrafts = async () => {
    const ready = timetableDrafts.filter((d) => d.title.trim() && d.dueDate);
    if (ready.length === 0) {
      setNotice({ tone: 'error', text: 'Fill in a date (YYYY-MM-DD) for at least one exam before saving.' });
      return;
    }
    setTimetableSaving(true);
    setNotice(null);
    try {
      await apiRequest('/api/planner/exams/batch', {
        method: 'POST',
        body: JSON.stringify({
          exams: ready.map((d) => ({
            courseCode: (d.courseCode || 'GEN').trim().toUpperCase(),
            courseName: (d.courseName || d.courseCode || d.title).trim(),
            kind: d.kind,
            title: d.title.trim(),
            dueDate: d.dueDate!,
            notes: [d.startTime ? `Time ${d.startTime}` : '', d.venue ? `Venue ${d.venue}` : '', d.notes ?? '']
              .filter(Boolean)
              .join(' · ') || null,
          })),
        }),
      });
      setTimetableDrafts([]);
      setTimetableFile(null);
      setTimetableProviderLabel(null);
      setTimetableMetaNote(null);
      setNotice({ tone: 'success', text: `Saved ${ready.length} exam${ready.length === 1 ? '' : 's'} to your planner.` });
      await loadPlanner();
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Unable to save timetable exams.',
      });
    } finally {
      setTimetableSaving(false);
    }
  };

  if (loading && !studentView && !parentView) {
    return (
      <div className="space-y-4" aria-busy="true">
        <div className="h-24 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/70" />
        <div className="h-48 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/70" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-900 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200">
        <p className="font-semibold">Unable to load study planner</p>
        <p className="mt-1">{error}</p>
        <button
          type="button"
          onClick={() => void loadPlanner()}
          className="mt-4 min-h-[44px] rounded-xl bg-red-900 px-4 text-sm font-medium text-white dark:bg-red-200 dark:text-red-950"
        >
          Retry
        </button>
      </div>
    );
  }

  // PARENT & ADMIN READ-ONLY VIEW (NO energy check-ins or private settings)
  if (currentUser.role !== 'student') {
    const pv = parentView;
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
              Study Planner
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Upcoming exams, assignments, and plan follow-through for linked students. Energy check-ins stay private to each student.
            </p>
          </div>
          {students.length > 0 && (
            <select
              value={selectedStudentId}
              onChange={(e) => {
                setSelectedStudentId(e.target.value);
                void loadPlanner(e.target.value);
              }}
              aria-label="Select student"
              className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            >
              {students.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.displayName} (@{s.username})
                </option>
              ))}
            </select>
          )}
        </div>

        {!pv ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
            No linked students available.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Plan Adherence */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Plan Follow-Through
                </h2>
                <span className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                  {pv.adherence.daysFollowedCount} / {pv.adherence.daysPlannedCount} days followed (7d)
                </span>
              </div>

              {pv.adherence.today ? (
                <div className="mt-4 rounded-xl bg-slate-50 p-4 dark:bg-slate-800/50">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Today ({pv.todayDate})
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 text-xs font-semibold ${
                        pv.adherence.today.followed
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-amber-700 dark:text-amber-400'
                      }`}
                    >
                      {pv.adherence.today.followed ? (
                        <>
                          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                          Followed ({pv.adherence.today.followPercent}%)
                        </>
                      ) : (
                        <>
                          <Clock className="h-4 w-4" aria-hidden="true" />
                          In progress ({pv.adherence.today.followPercent}%)
                        </>
                      )}
                    </span>
                  </div>
                  <p className="mt-2 text-xs text-slate-600 tabular-nums dark:text-slate-400">
                    {pv.adherence.today.acceptedBlocks} of {pv.adherence.today.plannedStudyBlocks} study blocks accepted ·{' '}
                    {pv.adherence.today.actualFocusMinutes} / {pv.adherence.today.plannedStudyMinutes} min focused
                  </p>
                </div>
              ) : (
                <p className="mt-4 rounded-xl bg-slate-50 p-4 text-sm text-slate-600 dark:bg-slate-800/50 dark:text-slate-400">
                  No plan generated for today yet.
                </p>
              )}

              {pv.adherence.recentDays.length > 0 && (
                <div className="mt-4 space-y-2">
                  {pv.adherence.recentDays.map((day) => (
                    <div
                      key={day.planDate}
                      className="flex items-center justify-between gap-3 border-t border-slate-100 pt-2 text-xs dark:border-slate-800"
                    >
                      <span className="font-mono text-slate-700 tabular-nums dark:text-slate-300">
                        {day.planDate}
                      </span>
                      <span className="text-slate-500 tabular-nums dark:text-slate-400">
                        {day.acceptedBlocks}/{day.plannedStudyBlocks} blocks · {day.actualFocusMinutes}m
                      </span>
                      <span
                        className={`font-semibold ${
                          day.followed
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {day.followed ? 'Followed' : 'Partial'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Exams & Assignments */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Exams &amp; Assignments ({pv.deadlines.length})
              </h2>
              {pv.deadlines.length === 0 ? (
                <p className="mt-4 text-sm text-slate-500 dark:text-slate-400">
                  No exams or assignments added yet.
                </p>
              ) : (
                <ul className="mt-4 space-y-2.5">
                  {pv.deadlines.map((d) => {
                    const countdown = daysUntilLabel(pv.todayDate, d.dueDate);
                    return (
                      <li
                        key={d.id}
                        className={`rounded-xl border p-3.5 ${
                          d.isCompleted
                            ? 'border-slate-200 bg-slate-50/60 opacity-70 dark:border-slate-800 dark:bg-slate-950/30'
                            : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950/40'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                              <span className="font-mono text-xs text-[#0F2942] dark:text-blue-400">
                                {d.courseCode}
                              </span>{' '}
                              {d.title}
                            </p>
                            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                              {d.kind === 'exam' ? 'Exam' : 'Assignment'} · {d.courseName} · {d.dueDate}
                            </p>
                          </div>
                          <span
                            className={`shrink-0 text-xs font-semibold ${
                              d.isCompleted
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : countdown.urgent
                                  ? 'text-rose-700 dark:text-rose-400'
                                  : 'text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            {d.isCompleted ? 'Done' : countdown.text}
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>
        )}
      </div>
    );
  }

  // STUDENT VIEW
  if (!studentView) return null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Adaptive Study Planner
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {studentView.todayDate} ({studentView.timezone}) · 25–50 min blocks, rest after school, nothing after bedtime ({studentView.settings.bedtime}).
          </p>
        </div>

        <div className="grid grid-cols-3 gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1 dark:border-slate-800 dark:bg-slate-900">
          <button
            type="button"
            onClick={() => setActiveSection('today')}
            className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors ${
              activeSection === 'today'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            Today
          </button>
          <button
            type="button"
            onClick={() => setActiveSection('exams')}
            className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors ${
              activeSection === 'exams'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
            Deadlines
          </button>
          <button
            type="button"
            onClick={() => setActiveSection('settings')}
            className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors ${
              activeSection === 'settings'
                ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
            Routine
          </button>
        </div>
      </div>

      {notice && (
        <div
          role={notice.tone === 'error' ? 'alert' : 'status'}
          className={`flex items-start justify-between gap-3 rounded-2xl border px-4 py-3 text-sm ${
            notice.tone === 'error'
              ? 'border-red-200 bg-red-50 text-red-900 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200'
              : notice.tone === 'warn'
                ? 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200'
                : 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-200'
          }`}
        >
          <span className="flex items-start gap-2">
            {notice.tone === 'error' || notice.tone === 'warn' ? (
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <span>
              {notice.text}
              {notice.tone === 'warn' && onOpenFocus && (
                <>
                  {' '}
                  <button
                    type="button"
                    onClick={onOpenFocus}
                    className="font-semibold underline hover:no-underline"
                  >
                    Go to Focus timer
                  </button>
                </>
              )}
            </span>
          </span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="shrink-0 rounded-lg p-1 hover:bg-black/5 dark:hover:bg-white/10"
            aria-label="Dismiss message"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {activeSection === 'today' && (
        <div className="space-y-6">
          {/* Natural-language quick input (draft only; student confirms before saving) */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 dark:border-slate-800 dark:bg-slate-900">
            <form onSubmit={(e) => void handleParseNaturalText(e)} className="flex flex-col gap-2 sm:flex-row">
              <div className="min-w-0 flex-1">
                <label htmlFor="nl-planner-input" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Quick note (optional AI helper)
                </label>
                <input
                  id="nl-planner-input"
                  type="text"
                  value={nlText}
                  onChange={(e) => setNlText(e.target.value)}
                  maxLength={600}
                  placeholder={`e.g. "I'm tired, heavy day, MTH202 test Friday"`}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <button
                type="submit"
                disabled={nlLoading || !nlText.trim()}
                className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 self-end rounded-xl border border-[#0F2942] px-4 text-sm font-semibold text-[#0F2942] hover:bg-[#0F2942]/5 disabled:opacity-50 dark:border-blue-400 dark:text-blue-300 dark:hover:bg-blue-500/10"
              >
                <Sparkles className="h-4 w-4" aria-hidden="true" />
                {nlLoading ? 'Reading...' : 'Draft update'}
              </button>
            </form>

            {nlDraft && (
              <div className="mt-4 space-y-3 rounded-xl border border-blue-200 bg-blue-50/50 p-4 text-xs dark:border-blue-900/50 dark:bg-blue-950/30">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold text-slate-900 dark:text-slate-100">
                    Review before saving: {nlDraft.summary}
                  </p>
                  {nlProviderLabel && (
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      AI answer · {nlProviderLabel}
                    </span>
                  )}
                </div>

                {nlDraft.checkin && (
                  <p className="text-slate-700 dark:text-slate-300">
                    <span className="font-semibold">Check-in:</span>{' '}
                    {[
                      nlDraft.checkin.energy ? `Energy ${nlDraft.checkin.energy}` : '',
                      nlDraft.checkin.heavyDay !== null ? `Heavy day: ${nlDraft.checkin.heavyDay ? 'Yes' : 'No'}` : '',
                      nlDraft.checkin.isSchoolDay !== null ? (nlDraft.checkin.isSchoolDay ? 'School day' : 'Free day') : '',
                      nlDraft.checkin.returnTime ? `Return ${nlDraft.checkin.returnTime}` : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                )}

                {nlDraft.exams.length > 0 && (
                  <ul className="space-y-1.5">
                    {nlDraft.exams.map((ex, idx) => (
                      <li key={idx} className="rounded-lg bg-white p-2.5 text-slate-800 dark:bg-slate-900 dark:text-slate-200">
                        <span className="font-mono font-semibold text-[#0F2942] dark:text-blue-400">
                          {ex.courseCode || 'GEN'}
                        </span>{' '}
                        {ex.title} ({ex.kind}) — <span className="font-semibold">{ex.dueDate}</span>
                      </li>
                    ))}
                  </ul>
                )}

                <div className="flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setNlDraft(null)}
                    className="min-h-[38px] rounded-xl border border-slate-200 bg-white px-3 font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  >
                    Discard
                  </button>
                  <button
                    type="button"
                    disabled={nlConfirming}
                    onClick={() => void handleConfirmNaturalDraft()}
                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#0F2942] px-4 font-semibold text-white disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950"
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    {nlConfirming ? 'Saving...' : 'Confirm & save'}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Quick 30-second Daily Check-in */}
          <form
            onSubmit={(e) => void handleSaveCheckin(e)}
            className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Quick Daily Check-in
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Takes under 30 seconds. Private — parents cannot see your energy check-in.
                </p>
              </div>
              {studentView.checkin && (
                <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                  Checked in today
                </span>
              )}
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Day type
                </span>
                <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1 dark:border-slate-700 dark:bg-slate-950">
                  <button
                    type="button"
                    onClick={() => setIsSchoolDay(true)}
                    className={`min-h-[38px] rounded-lg text-xs font-semibold ${
                      isSchoolDay
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    School day
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsSchoolDay(false)}
                    className={`min-h-[38px] rounded-lg text-xs font-semibold ${
                      !isSchoolDay
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    Free day
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="checkin-return-time"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  {isSchoolDay ? 'Return time home' : 'Start time'}
                </label>
                {isSchoolDay ? (
                  <input
                    id="checkin-return-time"
                    type="time"
                    value={returnTime}
                    onChange={(e) => setReturnTime(e.target.value)}
                    className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                ) : (
                  <p className="mt-1.5 flex min-h-[44px] items-center rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-400">
                    Flexible (max 5h study)
                  </p>
                )}
              </div>

              <div>
                <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Energy
                </span>
                <div className="mt-1.5 grid grid-cols-3 gap-1">
                  {([
                    { value: 'low', label: 'Low', Icon: BatteryLow },
                    { value: 'ok', label: 'OK', Icon: BatteryMedium },
                    { value: 'high', label: 'High', Icon: Battery },
                  ] as const).map(({ value, label, Icon }) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setEnergy(value)}
                      className={`inline-flex min-h-[44px] items-center justify-center gap-1 rounded-xl border text-xs font-semibold transition-colors ${
                        energy === value
                          ? 'border-[#0F2942] bg-[#0F2942] text-white dark:border-blue-500 dark:bg-blue-500 dark:text-slate-950'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Heavy day?
                </span>
                <div className="mt-1.5 grid grid-cols-2 gap-1">
                  <button
                    type="button"
                    onClick={() => setHeavyDay(false)}
                    className={`min-h-[44px] rounded-xl border text-xs font-semibold ${
                      !heavyDay
                        ? 'border-[#0F2942] bg-[#0F2942] text-white dark:border-blue-500 dark:bg-blue-500 dark:text-slate-950'
                        : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300'
                    }`}
                  >
                    No
                  </button>
                  <button
                    type="button"
                    onClick={() => setHeavyDay(true)}
                    className={`min-h-[44px] rounded-xl border text-xs font-semibold ${
                      heavyDay
                        ? 'border-[#0F2942] bg-[#0F2942] text-white dark:border-blue-500 dark:bg-blue-500 dark:text-slate-950'
                        : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300'
                    }`}
                  >
                    Yes
                  </button>
                </div>
              </div>
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
              {studentView.plan && (
                <button
                  type="button"
                  disabled={savingCheckin}
                  onClick={() => void handleRegeneratePlan()}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-200 px-4 text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  <RefreshCw className="h-4 w-4" aria-hidden="true" />
                  Refresh plan
                </button>
              )}
              <button
                type="submit"
                disabled={savingCheckin}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#0F2942] px-5 text-sm font-semibold text-white hover:bg-[#163a5c] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
              >
                <Sparkles className="h-4 w-4" aria-hidden="true" />
                {savingCheckin ? 'Building plan...' : "Build today's plan"}
              </button>
            </div>
          </form>

          {/* Today's Plan */}
          <section className="space-y-3">
            {studentView.academicContext &&
              (studentView.academicContext.effectiveHoliday.isHoliday ||
                studentView.academicContext.activeCourseFilterApplied) && (
                <div className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
                  {studentView.academicContext.effectiveHoliday.isHoliday ? (
                    <span className="font-semibold text-amber-800 dark:text-amber-300">
                      Holiday Plan active · {studentView.academicContext.effectiveHoliday.label}
                    </span>
                  ) : (
                    <span>
                      Focused on active term courses
                      {studentView.academicContext.activeTermLabel
                        ? ` (${studentView.academicContext.activeTermLabel})`
                        : ''}
                    </span>
                  )}
                </div>
              )}
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Today&apos;s Plan
              </h2>
              {studentView.plan && (
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    {studentView.plan.summaryNote}
                  </p>
                  <button
                    type="button"
                    disabled={insightsLoading}
                    onClick={() => void handleFetchPlannerInsights(Boolean(studentView.plan?.aiWhySummary))}
                    className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    <Sparkles className="h-3 w-3" aria-hidden="true" />
                    {insightsLoading
                      ? 'Loading...'
                      : studentView.plan.aiWhySummary
                        ? 'Refresh AI topics'
                        : 'Get topic hints'}
                  </button>
                </div>
              )}
            </div>

            {studentView.plan && (studentView.plan.aiWhySummary || insightsFallbackNote) && (
              <div className="rounded-xl border border-slate-200 bg-slate-50/80 px-4 py-3 text-xs dark:border-slate-800 dark:bg-slate-900/70">
                {studentView.plan.aiWhySummary && (
                  <p className="text-slate-700 dark:text-slate-200">
                    <span className="font-semibold">Why this plan:</span> {studentView.plan.aiWhySummary}
                    {studentView.plan.aiProviderLabel && (
                      <span className="ml-2 text-[11px] text-slate-500 dark:text-slate-400">
                        ({studentView.plan.aiProviderLabel})
                      </span>
                    )}
                  </p>
                )}
                {insightsFallbackNote && (
                  <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">
                    {insightsFallbackNote}
                  </p>
                )}
              </div>
            )}

            {studentView.weakTopics && studentView.weakTopics.length > 0 && onOpenQuiz && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200/80 bg-amber-50/60 px-4 py-2.5 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
                <span>
                  {studentView.weakTopics.length} weak {studentView.weakTopics.length === 1 ? 'topic' : 'topics'} from Quiz Room fed into your study blocks.
                </span>
                <button
                  type="button"
                  onClick={onOpenQuiz}
                  className="inline-flex items-center gap-1 font-semibold underline hover:no-underline"
                >
                  <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  Practice in Quiz Room
                </button>
              </div>
            )}

            {!studentView.plan ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
                Complete the quick check-in above to build your study blocks for today.
              </div>
            ) : studentView.plan.items.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
                {studentView.plan.summaryNote || 'No study blocks left before bedtime today.'}
              </div>
            ) : (
              <div className="space-y-3">
                {studentView.plan.items.map((item) => {
                  const isStudy = item.itemType === 'study';
                  const isRelax = item.itemType === 'relax';
                  const isActionable = (isStudy || isRelax) && item.status === 'pending';
                  const busy = itemBusyId === item.id;
                  return (
                    <article
                      key={item.id}
                      className={`rounded-2xl border p-4 transition-colors ${
                        item.status === 'dismissed'
                          ? 'border-slate-200 bg-slate-50/70 opacity-60 dark:border-slate-800 dark:bg-slate-900/40'
                          : isStudy
                            ? 'border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900'
                            : isRelax
                              ? 'border-emerald-200 bg-emerald-50/50 dark:border-emerald-900/50 dark:bg-emerald-950/25'
                              : 'border-slate-200 bg-slate-50/80 dark:border-slate-800 dark:bg-slate-900/60'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-semibold text-slate-700 tabular-nums dark:text-slate-300">
                              {item.startTime} – {item.endTime}
                            </span>
                            <span className="text-xs text-slate-500 tabular-nums dark:text-slate-400">
                              {item.durationMinutes} min
                            </span>
                            <span
                              className={`text-xs font-semibold ${
                                isStudy
                                  ? 'text-[#0F2942] dark:text-blue-400'
                                  : isRelax
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : 'text-slate-500 dark:text-slate-400'
                              }`}
                            >
                              {itemTypeLabel(item.itemType)}
                            </span>
                            {item.status !== 'pending' && (
                              <span className="text-xs font-semibold capitalize text-slate-600 dark:text-slate-300">
                                · {item.status}
                              </span>
                            )}
                          </div>

                          <h3 className="mt-1 flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                            {!isStudy && (
                              <Coffee className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                            )}
                            <span>{item.title}</span>
                          </h3>
                          {item.suggestedTopic && (
                            <p className="mt-1 text-xs font-medium text-[#0F2942] dark:text-blue-300">
                              Suggested topic: {item.suggestedTopic}
                            </p>
                          )}
                          {item.reason && (
                            <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                              Why: {item.reason}
                            </p>
                          )}
                        </div>

                        {isActionable && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleItemAction(item, 'accept')}
                              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#0F2942] px-3 text-xs font-semibold text-white hover:bg-[#163a5c] disabled:opacity-50 dark:bg-blue-500 dark:text-slate-950"
                            >
                              {isStudy ? (
                                <>
                                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                                  Accept &amp; start
                                </>
                              ) : (
                                <>
                                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                  Accept
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleItemAction(item, 'postpone')}
                              className="min-h-[38px] rounded-xl border border-slate-200 px-3 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                            >
                              Postpone
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleItemAction(item, 'dismiss')}
                              className="min-h-[38px] rounded-xl border border-slate-200 px-3 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800"
                            >
                              Dismiss
                            </button>
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          {/* Suppressed / learned suggestions */}
          {studentView.suppressed.length > 0 && (
            <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <button
                type="button"
                onClick={() => setShowSuppressed((prev) => !prev)}
                className="flex w-full items-center justify-between text-left text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                <span className="inline-flex items-center gap-1.5">
                  <EyeOff className="h-4 w-4 text-slate-400" aria-hidden="true" />
                  Paused suggestions ({studentView.suppressed.length} often dismissed)
                </span>
                <span>{showSuppressed ? 'Hide' : 'Show'}</span>
              </button>
              {showSuppressed && (
                <ul className="mt-3 space-y-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                  {studentView.suppressed.map((sup) => (
                    <li
                      key={sup.subjectKey}
                      className="flex flex-wrap items-center justify-between gap-2 text-xs"
                    >
                      <span className="text-slate-700 dark:text-slate-300">
                        {sup.label} (dismissed {sup.dismissedCount}×)
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleRestoreSuppressed(sup.subjectKey)}
                        className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                      >
                        <RotateCcw className="h-3 w-3" aria-hidden="true" />
                        Bring back
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}

      {activeSection === 'exams' && (
        <div className="space-y-6">
          {/* Exam Timetable Reader (Photo or PDF, consent-gated for photos/scans) */}
          <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Read Exam Timetable (Photo or PDF)
                </h2>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  Upload a timetable to draft exam dates. Text PDFs have names/IDs scrubbed before sending; photos ask for consent first.
                </p>
              </div>
              <div>
                <input
                  ref={timetableInputRef}
                  type="file"
                  accept="application/pdf,image/png,image/jpeg,image/webp,.pdf,.png,.jpg,.jpeg,.webp"
                  onChange={(e) => void handleTimetableFileSelected(e)}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={timetableLoading}
                  onClick={() => timetableInputRef.current?.click()}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-[#0F2942] px-4 text-xs font-semibold text-[#0F2942] hover:bg-[#0F2942]/5 disabled:opacity-50 dark:border-blue-400 dark:text-blue-300"
                >
                  <FileUp className="h-4 w-4" aria-hidden="true" />
                  {timetableLoading ? 'Reading...' : 'Upload timetable'}
                </button>
              </div>
            </div>

            {timetableConsentPrompt && timetableFile && (
              <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200">
                <p className="font-semibold">Consent required before sending this file</p>
                <p>{timetableConsentPrompt.message}</p>
                <div className="flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setTimetableConsentPrompt(null);
                      setTimetableFile(null);
                    }}
                    className="min-h-[38px] rounded-xl border border-amber-300 bg-white px-3 font-medium text-amber-900 dark:border-amber-800 dark:bg-slate-900 dark:text-amber-200"
                  >
                    Cancel (add manually)
                  </button>
                  <button
                    type="button"
                    disabled={timetableLoading}
                    onClick={() => void runTimetableUpload(timetableFile, true)}
                    className="min-h-[38px] rounded-xl bg-amber-800 px-4 font-semibold text-white hover:bg-amber-900 disabled:opacity-60"
                  >
                    I agree — read with AI
                  </button>
                </div>
              </div>
            )}

            {timetableDrafts.length > 0 && (
              <div className="space-y-3 border-t border-slate-100 pt-4 dark:border-slate-800">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    Edit &amp; confirm extracted exams ({timetableDrafts.length})
                  </span>
                  <span>
                    {timetableProviderLabel ? `AI answer · ${timetableProviderLabel}` : ''}
                    {timetableMetaNote ? ` · ${timetableMetaNote}` : ''}
                  </span>
                </div>

                <div className="space-y-2.5">
                  {timetableDrafts.map((row, idx) => (
                    <div
                      key={idx}
                      className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3 sm:grid-cols-12 dark:border-slate-800 dark:bg-slate-950/50"
                    >
                      <input
                        type="text"
                        value={row.courseCode ?? ''}
                        onChange={(e) =>
                          setTimetableDrafts((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, courseCode: e.target.value } : item)),
                          )
                        }
                        placeholder="Code"
                        className="min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs sm:col-span-2 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                      />
                      <input
                        type="text"
                        value={row.title}
                        onChange={(e) =>
                          setTimetableDrafts((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, title: e.target.value } : item)),
                          )
                        }
                        placeholder="Title"
                        className="min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs sm:col-span-4 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                      />
                      <input
                        type="date"
                        value={row.dueDate ?? ''}
                        onChange={(e) =>
                          setTimetableDrafts((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, dueDate: e.target.value || null } : item)),
                          )
                        }
                        className="min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs sm:col-span-3 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                      />
                      <input
                        type="text"
                        value={row.venue ?? ''}
                        onChange={(e) =>
                          setTimetableDrafts((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, venue: e.target.value || null } : item)),
                          )
                        }
                        placeholder="Venue"
                        className="min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs sm:col-span-2 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                      />
                      <button
                        type="button"
                        onClick={() => setTimetableDrafts((prev) => prev.filter((_, i) => i !== idx))}
                        className="flex min-h-[38px] items-center justify-center rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50 sm:col-span-1 dark:border-rose-900/60 dark:text-rose-400"
                        aria-label="Remove row"
                      >
                        <X className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>

                <div className="flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setTimetableDrafts([])}
                    className="min-h-[40px] rounded-xl border border-slate-200 px-3 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-300"
                  >
                    Discard list
                  </button>
                  <button
                    type="button"
                    disabled={timetableSaving}
                    onClick={() => void handleSaveTimetableDrafts()}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#0F2942] px-4 text-xs font-semibold text-white disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950"
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    {timetableSaving ? 'Saving...' : 'Save confirmed exams'}
                  </button>
                </div>
              </div>
            )}
          </section>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <form
            onSubmit={(e) => void handleAddExam(e)}
            className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
          >
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Add Exam or Assignment
            </h2>

            {studentView.courses.length > 0 && (
              <div>
                <label
                  htmlFor="exam-course-picker"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Pick from your courses (optional)
                </label>
                <select
                  id="exam-course-picker"
                  value=""
                  onChange={(e) => {
                    const picked = studentView.courses.find((c) => c.courseCode === e.target.value);
                    if (picked) {
                      setExamCourseCode(picked.courseCode);
                      setExamCourseName(picked.courseName);
                    }
                  }}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  <option value="">Choose course...</option>
                  {studentView.courses.map((c) => (
                    <option key={c.courseCode} value={c.courseCode}>
                      {c.courseCode} — {c.courseName}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="exam-code"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Course code *
                </label>
                <input
                  id="exam-code"
                  type="text"
                  required
                  value={examCourseCode}
                  onChange={(e) => setExamCourseCode(e.target.value)}
                  placeholder="MTH101"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label
                  htmlFor="exam-kind"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Type
                </label>
                <select
                  id="exam-kind"
                  value={examKind}
                  onChange={(e) => setExamKind(e.target.value as PlannerDeadlineKind)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  <option value="exam">Exam</option>
                  <option value="assignment">Assignment</option>
                </select>
              </div>
            </div>

            <div>
              <label
                htmlFor="exam-course-name"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Course name
              </label>
              <input
                id="exam-course-name"
                type="text"
                value={examCourseName}
                onChange={(e) => setExamCourseName(e.target.value)}
                placeholder="Calculus I"
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="exam-title"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Title *
                </label>
                <input
                  id="exam-title"
                  type="text"
                  required
                  value={examTitle}
                  onChange={(e) => setExamTitle(e.target.value)}
                  placeholder="Midterm exam"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label
                  htmlFor="exam-due"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
                >
                  Due date *
                </label>
                <input
                  id="exam-due"
                  type="date"
                  required
                  value={examDueDate}
                  onChange={(e) => setExamDueDate(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="exam-notes"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Notes (optional)
              </label>
              <input
                id="exam-notes"
                type="text"
                value={examNotes}
                onChange={(e) => setExamNotes(e.target.value)}
                placeholder="Chapters 1-4"
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>

            <button
              type="submit"
              disabled={savingExam}
              className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-[#0F2942] px-4 text-sm font-semibold text-white hover:bg-[#163a5c] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              {savingExam ? 'Saving...' : 'Add deadline'}
            </button>
          </form>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Upcoming Deadlines ({studentView.deadlines.length})
            </h2>
            {studentView.deadlines.length === 0 ? (
              <p className="mt-4 text-sm text-slate-500 dark:text-slate-400">
                No exams or assignments added yet.
              </p>
            ) : (
              <ul className="mt-4 space-y-2.5">
                {studentView.deadlines.map((d) => {
                  const countdown = daysUntilLabel(studentView.todayDate, d.dueDate);
                  return (
                    <li
                      key={d.id}
                      className={`flex items-start justify-between gap-3 rounded-xl border p-3.5 ${
                        d.isCompleted
                          ? 'border-slate-200 bg-slate-50/70 opacity-70 dark:border-slate-800 dark:bg-slate-950/30'
                          : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950/40'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                          <span className="font-mono text-xs text-[#0F2942] dark:text-blue-400">
                            {d.courseCode}
                          </span>{' '}
                          {d.title}
                        </p>
                        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                          {d.kind === 'exam' ? 'Exam' : 'Assignment'} · {d.dueDate} ·{' '}
                          <span className={countdown.urgent && !d.isCompleted ? 'font-semibold text-rose-700 dark:text-rose-400' : ''}>
                            {d.isCompleted ? 'Completed' : countdown.text}
                          </span>
                        </p>
                        {d.notes && (
                          <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">{d.notes}</p>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void handleToggleExamDone(d)}
                          title={d.isCompleted ? 'Mark active' : 'Mark done'}
                          className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                          aria-label={d.isCompleted ? 'Mark active' : 'Mark done'}
                        >
                          <Check className="h-4 w-4" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteExam(d.id)}
                          title="Delete"
                          className="flex h-8 w-8 items-center justify-center rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-400 dark:hover:bg-rose-950/40"
                          aria-label="Delete deadline"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
        </div>
      )}

      {activeSection === 'settings' && (
        <form
          onSubmit={(e) => void handleSaveSettings(e)}
          className="space-y-6 rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 dark:border-slate-800 dark:bg-slate-900"
        >
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              My Routine Settings
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Used to build your daily study plan. Nothing is ever scheduled during fixed commitments or after bedtime.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label
                htmlFor="set-leave"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Usual leave time
              </label>
              <input
                id="set-leave"
                type="time"
                value={usualLeaveTime}
                onChange={(e) => setUsualLeaveTime(e.target.value)}
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
            <div>
              <label
                htmlFor="set-return"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Usual return time
              </label>
              <input
                id="set-return"
                type="time"
                value={usualReturnTime}
                onChange={(e) => setUsualReturnTime(e.target.value)}
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
            <div>
              <label
                htmlFor="set-bedtime"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Bedtime (hard stop)
              </label>
              <input
                id="set-bedtime"
                type="time"
                value={bedtime}
                onChange={(e) => setBedtime(e.target.value)}
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
          </div>

          {/* Fixed Commitments */}
          <div className="border-t border-slate-200 pt-5 dark:border-slate-800">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Fixed Commitments (chores, sports, lessons)
            </h3>
            {commitments.length > 0 && (
              <ul className="mt-3 space-y-2">
                {commitments.map((c) => (
                  <li
                    key={c.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950/50"
                  >
                    <span className="text-slate-800 dark:text-slate-200">
                      <span className="font-semibold">{c.label}</span> · {c.startTime}–{c.endTime} ·{' '}
                      {c.days.map((d) => DAY_LABELS[d]).join(', ')}
                    </span>
                    <button
                      type="button"
                      onClick={() => setCommitments((prev) => prev.filter((x) => x.id !== c.id))}
                      className="text-rose-600 hover:underline dark:text-rose-400"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <div className="mt-3 space-y-2 rounded-xl border border-dashed border-slate-300 p-3 dark:border-slate-700">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <input
                  type="text"
                  value={newCommitLabel}
                  onChange={(e) => setNewCommitLabel(e.target.value)}
                  placeholder="e.g. Football training"
                  className="min-h-[40px] rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
                <input
                  type="time"
                  value={newCommitStart}
                  onChange={(e) => setNewCommitStart(e.target.value)}
                  className="min-h-[40px] rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
                <input
                  type="time"
                  value={newCommitEnd}
                  onChange={(e) => setNewCommitEnd(e.target.value)}
                  className="min-h-[40px] rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1">
                  {DAY_LABELS.map((lbl, idx) => {
                    const active = newCommitDays.includes(idx);
                    return (
                      <button
                        key={lbl}
                        type="button"
                        onClick={() =>
                          setNewCommitDays((prev) =>
                            prev.includes(idx) ? prev.filter((d) => d !== idx) : [...prev, idx],
                          )
                        }
                        className={`min-h-[32px] rounded-lg px-2 text-xs font-medium ${
                          active
                            ? 'bg-[#0F2942] text-white dark:bg-blue-500 dark:text-slate-950'
                            : 'border border-slate-200 text-slate-600 dark:border-slate-700 dark:text-slate-400'
                        }`}
                      >
                        {lbl}
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  onClick={addCommitment}
                  className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Add
                </button>
              </div>
            </div>
          </div>

          {/* Favourite Relaxation Activities */}
          <div className="border-t border-slate-200 pt-5 dark:border-slate-800">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Favourite Relaxation Activities
            </h3>
            {relaxActivities.length > 0 && (
              <ul className="mt-3 space-y-2">
                {relaxActivities.map((a) => (
                  <li
                    key={a.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950/50"
                  >
                    <span className="text-slate-800 dark:text-slate-200">
                      <span className="font-semibold">{a.label}</span> · {a.durationMinutes} min
                    </span>
                    <button
                      type="button"
                      onClick={() => setRelaxActivities((prev) => prev.filter((x) => x.id !== a.id))}
                      className="text-rose-600 hover:underline dark:text-rose-400"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <div className="mt-3 flex flex-col gap-2 rounded-xl border border-dashed border-slate-300 p-3 sm:flex-row dark:border-slate-700">
              <input
                type="text"
                value={newRelaxLabel}
                onChange={(e) => setNewRelaxLabel(e.target.value)}
                placeholder="e.g. Drawing, football, reading"
                className="min-h-[40px] flex-1 rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
              <input
                type="number"
                min={10}
                max={60}
                value={newRelaxMinutes}
                onChange={(e) => setNewRelaxMinutes(Number(e.target.value))}
                className="min-h-[40px] w-24 rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                aria-label="Duration in minutes"
              />
              <button
                type="button"
                onClick={addRelaxActivity}
                className="inline-flex min-h-[40px] items-center justify-center gap-1 rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Add
              </button>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingSettings}
              className="min-h-[44px] rounded-xl bg-[#0F2942] px-6 text-sm font-semibold text-white hover:bg-[#163a5c] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950"
            >
              {savingSettings ? 'Saving...' : 'Save routine settings'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
