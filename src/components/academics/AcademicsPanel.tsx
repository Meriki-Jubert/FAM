import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  CalendarRange,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  FileUp,
  GraduationCap,
  History,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  SunMedium,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import { cachedApiGet } from '../../lib/offlineSync';
import { formatTimestamp } from '../../lib/format';
import type {
  AcademicContextSourceItemDTO,
  AcademicOutlookDTO,
  AcademicOutlookPayload,
  AcademicOutlookScope,
  CourseAttemptHistoryGroupDTO,
  CourseCaHistoryEntryDTO,
  EnrolledCourseDTO,
  EnrollmentType,
  HolidayKind,
  HolidayModeOverride,
  HolidayPrepPayload,
  ParentBriefPayload,
  ParsedRegistrationCourseDTO,
  SelectableAcademicYearDTO,
  SemesterName,
  StudentAcademicProfileDTO,
  StudentSummary,
  User,
} from '../../types';

interface AcademicsPanelProps {
  currentUser: User;
  isPastYearView?: boolean;
  viewYear?: string;
  onYearsUpdated?: () => void;
  onOpenPlanner?: () => void;
  onOpenAiTutor?: () => void;
}

type SectionTab = 'courses' | 'resits' | 'outlook';

function riskLabel(level: EnrolledCourseDTO['riskLevel']): string {
  if (level === 'high') return 'High risk';
  if (level === 'watch') return 'Watch';
  return 'On track';
}

function riskTextClass(level: EnrolledCourseDTO['riskLevel']): string {
  if (level === 'high') return 'text-rose-700 dark:text-rose-400';
  if (level === 'watch') return 'text-amber-700 dark:text-amber-400';
  return 'text-emerald-700 dark:text-emerald-400';
}

function enrollmentTypeLabel(type: EnrollmentType): string {
  if (type === 'carry_over') return 'Carry-over';
  if (type === 'resit') return 'Resit';
  return 'Regular';
}

function defaultAcademicYear(): string {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth() + 1;
  return m >= 9 ? `${y}/${y + 1}` : `${y - 1}/${y}`;
}

function academicYearPresets(): string[] {
  const y = new Date().getUTCFullYear();
  return [
    `${y - 2}/${y - 1}`,
    `${y - 1}/${y}`,
    `${y}/${y + 1}`,
    `${y + 1}/${y + 2}`,
  ];
}

function normalizeYearKeyUi(raw: string | null | undefined): string {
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

const LEVEL_PRESETS = ['100', '200', '300', '400', '500', 'Masters'] as const;

export function AcademicsPanel({
  currentUser,
  isPastYearView = false,
  viewYear,
  onYearsUpdated,
  onOpenPlanner,
  onOpenAiTutor,
}: AcademicsPanelProps) {
  const canEdit = (currentUser.role === 'student' || currentUser.role === 'admin') && !isPastYearView;
  const isParent = currentUser.role === 'parent';

  const [students, setStudents] = useState<StudentSummary[]>([]);
  const [selectedStudentId, setSelectedStudentId] = useState<string>(
    currentUser.role === 'student' ? currentUser.id : '',
  );
  const [activeTab, setActiveTab] = useState<SectionTab>('courses');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error' | 'warn'; text: string } | null>(null);

  const [profile, setProfile] = useState<StudentAcademicProfileDTO | null>(null);
  const [courses, setCourses] = useState<EnrolledCourseDTO[]>([]);
  const [attemptHistory, setAttemptHistory] = useState<CourseAttemptHistoryGroupDTO[]>([]);
  const [contextSources, setContextSources] = useState<AcademicContextSourceItemDTO[]>([]);

  // Profile / Active Term editor state
  const [showProfileEditor, setShowProfileEditor] = useState(false);
  const [institution, setInstitution] = useState('');
  const [faculty, setFaculty] = useState('');
  const [department, setDepartment] = useState('');
  const [programLevel, setProgramLevel] = useState('');
  const [specialization, setSpecialization] = useState('');
  const [academicGoals, setAcademicGoals] = useState('');
  const [academicYear, setAcademicYear] = useState(defaultAcademicYear());
  const [semester, setSemester] = useState<SemesterName>('First Semester');
  const [termStartDate, setTermStartDate] = useState('');
  const [termEndDate, setTermEndDate] = useState('');
  const [holidayModeOverride, setHolidayModeOverride] = useState<HolidayModeOverride>('auto');
  const [holidayKindOverride, setHolidayKindOverride] = useState<HolidayKind | ''>('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [savingQuickTerm, setSavingQuickTerm] = useState(false);

  // Add course form
  const [showAddCourse, setShowAddCourse] = useState(false);
  const [newCode, setNewCode] = useState('');
  const [newName, setNewName] = useState('');
  const [newCredits, setNewCredits] = useState('3');
  const [newType, setNewType] = useState<EnrollmentType>('regular');
  const [newOriginSem, setNewOriginSem] = useState('');
  const [newIsPreview, setNewIsPreview] = useState(false);
  const [savingCourse, setSavingCourse] = useState(false);

  // CA inline editor
  const [editingCaId, setEditingCaId] = useState<string | null>(null);
  const [caMarkInput, setCaMarkInput] = useState('');
  const [caMaxInput, setCaMaxInput] = useState('30');
  const [caNoteInput, setCaNoteInput] = useState('');
  const [savingCa, setSavingCa] = useState(false);
  const [caHistoryOpenId, setCaHistoryOpenId] = useState<string | null>(null);
  const [caHistoryMap, setCaHistoryMap] = useState<Record<string, CourseCaHistoryEntryDTO[]>>({});
  const [movingCourseId, setMovingCourseId] = useState<string | null>(null);
  const [syncingCarryOvers, setSyncingCarryOvers] = useState(false);

  // Registration PDF upload
  const pdfInputRef = useRef<HTMLInputElement | null>(null);
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [pdfConsentPrompt, setPdfConsentPrompt] = useState<string | null>(null);
  const [pdfDrafts, setPdfDrafts] = useState<ParsedRegistrationCourseDTO[]>([]);
  const [pdfDraftNotice, setPdfDraftNotice] = useState<string | null>(null);
  const [pdfDraftIsPreview, setPdfDraftIsPreview] = useState(false);
  const [savingPdfDrafts, setSavingPdfDrafts] = useState(false);

  // AI Outlook state
  const [outlookScope, setOutlookScope] = useState<AcademicOutlookScope>(
    isParent ? 'parent_brief' : 'term_outlook',
  );
  const [outlook, setOutlook] = useState<AcademicOutlookDTO | null>(null);
  const [outlookLoading, setOutlookLoading] = useState(false);

  // Academic Year History (2015/2016..current Level & Department)
  const [yearRecords, setYearRecords] = useState<SelectableAcademicYearDTO[]>([]);
  const [showYearHistory, setShowYearHistory] = useState(false);
  const [showAllYearHistoryRows, setShowAllYearHistoryRows] = useState(false);
  const [editingYearRow, setEditingYearRow] = useState<string | null>(null);
  const [yrLevelInput, setYrLevelInput] = useState('');
  const [yrDeptInput, setYrDeptInput] = useState('');
  const [savingYearHist, setSavingYearHist] = useState(false);

  const syncProfileForm = (p: StudentAcademicProfileDTO) => {
    setInstitution(p.institution ?? '');
    setFaculty(p.faculty ?? '');
    setDepartment(p.department ?? '');
    setProgramLevel(p.programLevel ?? '');
    setSpecialization(p.specialization ?? '');
    setAcademicGoals(p.academicGoals ?? '');
    setAcademicYear(p.academicYear ?? defaultAcademicYear());
    setSemester(p.semester ?? 'First Semester');
    setTermStartDate(p.termStartDate ?? '');
    setTermEndDate(p.termEndDate ?? '');
    setHolidayModeOverride(p.holidayModeOverride);
    setHolidayKindOverride(p.holidayKindOverride ?? '');
  };

  const applyTermSelectionDates = (nextYear: string, nextSemester: SemesterName) => {
    const normYear = normalizeYearKeyUi(nextYear);
    const known = profile?.knownTermDates?.find(
      (d) => normalizeYearKeyUi(d.academicYear) === normYear && d.semester === nextSemester,
    );
    if (known) {
      setTermStartDate(known.startDate);
      setTermEndDate(known.endDate);
      return;
    }
    if (
      profile &&
      normalizeYearKeyUi(profile.academicYear) === normYear &&
      profile.semester === nextSemester
    ) {
      setTermStartDate(profile.termStartDate ?? '');
      setTermEndDate(profile.termEndDate ?? '');
      return;
    }
    setTermStartDate('');
    setTermEndDate('');
  };

  useEffect(() => {
    let active = true;
    const loadStudents = async () => {
      try {
        const { data: res } = await cachedApiGet<{ students: StudentSummary[] }>('/api/academics/students');
        if (!active) return;
        setStudents(res.students);
        if (currentUser.role !== 'student' && res.students.length > 0) {
          setSelectedStudentId((prev) => prev || res.students[0].id);
        }
      } catch (err) {
        if (!active) return;
        setError(err instanceof ApiError ? err.message : 'Unable to load students.');
        setLoading(false);
      }
    };
    void loadStudents();
    return () => {
      active = false;
    };
  }, [currentUser.role]);

  const loadAcademicsData = useCallback(async (targetId: string) => {
    if (!targetId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [profWrap, coursesWrap, historyWrap, summaryWrap, yearsWrap] = await Promise.all([
        cachedApiGet<{ profile: StudentAcademicProfileDTO }>(`/api/academics/students/${targetId}/profile`),
        cachedApiGet<{ courses: EnrolledCourseDTO[] }>(`/api/academics/students/${targetId}/courses`),
        cachedApiGet<{ history: CourseAttemptHistoryGroupDTO[] }>(
          `/api/academics/students/${targetId}/attempt-history`,
        ),
        cachedApiGet<{ sourcesSummary: AcademicContextSourceItemDTO[] }>(
          `/api/academics/students/${targetId}/ai-context-summary`,
        ),
        cachedApiGet<{ years: SelectableAcademicYearDTO[] }>(`/api/academics/students/${targetId}/years`),
      ]);
      setProfile(profWrap.data.profile);
      syncProfileForm(profWrap.data.profile);
      setCourses(coursesWrap.data.courses);
      setAttemptHistory(historyWrap.data.history);
      setContextSources(summaryWrap.data.sourcesSummary);
      setYearRecords(yearsWrap.data.years ?? []);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load academics.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedStudentId) {
      void loadAcademicsData(selectedStudentId);
      setOutlook(null);
      setEditingYearRow(null);
    }
  }, [selectedStudentId, loadAcademicsData]);

  useEffect(() => {
    if (isPastYearView && activeTab === 'outlook') {
      setActiveTab('courses');
    }
  }, [isPastYearView, activeTab]);

  const loadOutlook = useCallback(
    async (scope: AcademicOutlookScope, refresh = false) => {
      if (!selectedStudentId) return;
      setOutlookLoading(true);
      try {
        const res = await apiRequest<{ outlook: AcademicOutlookDTO }>(
          `/api/academics/students/${selectedStudentId}/ai-outlook`,
          {
            method: 'POST',
            body: JSON.stringify({ scope, refresh }),
          },
        );
        setOutlook(res.outlook);
      } catch (err) {
        setNotice({
          tone: 'error',
          text: err instanceof ApiError ? err.message : 'Could not load AI academic outlook.',
        });
      } finally {
        setOutlookLoading(false);
      }
    },
    [selectedStudentId],
  );

  useEffect(() => {
    if (!isPastYearView && activeTab === 'outlook' && selectedStudentId && !outlook && !outlookLoading) {
      void loadOutlook(outlookScope, false);
    }
  }, [isPastYearView, activeTab, selectedStudentId, outlook, outlookLoading, outlookScope, loadOutlook]);

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedStudentId) return;
    setSavingProfile(true);
    setNotice(null);
    try {
      const res = await apiRequest<{ profile: StudentAcademicProfileDTO }>(
        `/api/academics/students/${selectedStudentId}/profile`,
        {
          method: 'PUT',
          body: JSON.stringify({
            institution: institution.trim() || null,
            faculty: faculty.trim() || null,
            department: department.trim() || null,
            programLevel: programLevel.trim() || null,
            specialization: specialization.trim() || null,
            academicGoals: academicGoals.trim() || null,
            academicYear: academicYear.trim() || null,
            semester,
            termStartDate: termStartDate || null,
            termEndDate: termEndDate || null,
            holidayModeOverride,
            holidayKindOverride: holidayKindOverride || null,
          }),
        },
      );
      setProfile(res.profile);
      syncProfileForm(res.profile);
      setShowProfileEditor(false);
      setOutlook(null);
      setNotice({ tone: 'success', text: 'Academic profile and active term saved.' });
      onYearsUpdated?.();
      void loadAcademicsData(selectedStudentId);
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Could not save academic profile.',
      });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSaveQuickTerm = async () => {
    if (!selectedStudentId) return;
    setSavingQuickTerm(true);
    setNotice(null);
    try {
      const res = await apiRequest<{ profile: StudentAcademicProfileDTO }>(
        `/api/academics/students/${selectedStudentId}/profile`,
        {
          method: 'PUT',
          body: JSON.stringify({
            programLevel: programLevel.trim() || null,
            academicYear: academicYear.trim() || null,
            semester,
            termStartDate: termStartDate || null,
            termEndDate: termEndDate || null,
          }),
        },
      );
      setProfile(res.profile);
      syncProfileForm(res.profile);
      setOutlook(null);
      setNotice({
        tone: 'success',
        text:
          termStartDate && termEndDate
            ? `Active term updated to ${res.profile.academicYear ?? academicYear} · ${res.profile.semester ?? semester} (dates synced to Semester Wrapped).`
            : `Active term updated to ${res.profile.academicYear ?? academicYear} · ${res.profile.semester ?? semester}.`,
      });
      onYearsUpdated?.();
      void loadAcademicsData(selectedStudentId);
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Could not update active term.',
      });
    } finally {
      setSavingQuickTerm(false);
    }
  };

  const handleAddCourse = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedStudentId) return;
    setSavingCourse(true);
    setNotice(null);
    try {
      await apiRequest(`/api/academics/students/${selectedStudentId}/courses`, {
        method: 'POST',
        body: JSON.stringify({
          academicYear: profile?.academicYear || academicYear || defaultAcademicYear(),
          semester: profile?.semester || semester || 'First Semester',
          courseCode: newCode.trim().toUpperCase(),
          courseName: newName.trim(),
          creditValue: Number(newCredits) || 0,
          enrollmentType: newType,
          originSemesterLabel: newOriginSem.trim() || null,
          source: 'manual',
          isUpcomingPreview: newIsPreview,
        }),
      });
      setNewCode('');
      setNewName('');
      setNewCredits('3');
      setNewType('regular');
      setNewOriginSem('');
      setNewIsPreview(false);
      setShowAddCourse(false);
      setOutlook(null);
      setNotice({ tone: 'success', text: 'Course saved to your academic record.' });
      onYearsUpdated?.();
      void loadAcademicsData(selectedStudentId);
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Could not save course.',
      });
    } finally {
      setSavingCourse(false);
    }
  };

  const handleDeleteCourse = async (courseId: string) => {
    if (!selectedStudentId) return;
    setNotice(null);
    try {
      await apiRequest(`/api/academics/students/${selectedStudentId}/courses/${courseId}`, {
        method: 'DELETE',
      });
      setCourses((prev) => prev.filter((c) => c.id !== courseId));
      setOutlook(null);
      onYearsUpdated?.();
      setNotice({ tone: 'success', text: 'Course removed.' });
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Could not remove course.',
      });
    }
  };

  const handleMoveCourseSemester = async (course: EnrolledCourseDTO) => {
    if (!selectedStudentId) return;
    const targetSemester: SemesterName =
      course.semester === 'First Semester' ? 'Second Semester' : 'First Semester';
    setMovingCourseId(course.id);
    setNotice(null);
    try {
      await apiRequest(
        `/api/academics/students/${selectedStudentId}/courses/${course.id}/move-semester`,
        {
          method: 'POST',
          body: JSON.stringify({ targetSemester }),
        },
      );
      setOutlook(null);
      onYearsUpdated?.();
      await loadAcademicsData(selectedStudentId);
      setNotice({
        tone: 'success',
        text: `Moved ${course.courseCode} to ${course.academicYear} · ${targetSemester}.`,
      });
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Could not move course semester.',
      });
    } finally {
      setMovingCourseId(null);
    }
  };

  const handleSyncCarryOvers = async () => {
    if (!selectedStudentId) return;
    setSyncingCarryOvers(true);
    setNotice(null);
    try {
      const res = await apiRequest<{
        added: Array<{
          courseCode: string;
          targetAcademicYear: string;
          targetSemester: string;
        }>;
      }>(`/api/academics/students/${selectedStudentId}/carry-overs/sync`, {
        method: 'POST',
      });
      if (res.added.length === 0) {
        setNotice({
          tone: 'success',
          text: 'All failed verified courses are already placed as carry-overs for next year (no duplicates added).',
        });
      } else {
        const list = res.added
          .map((a) => `${a.courseCode} → ${a.targetAcademicYear} · ${a.targetSemester}`)
          .join(', ');
        setNotice({
          tone: 'success',
          text: `Added ${res.added.length} carry-over${res.added.length === 1 ? '' : 's'}: ${list}.`,
        });
        onYearsUpdated?.();
        await loadAcademicsData(selectedStudentId);
      }
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Could not sync carry-overs.',
      });
    } finally {
      setSyncingCarryOvers(false);
    }
  };

  const handleOpenCaEdit = (course: EnrolledCourseDTO) => {
    setEditingCaId(course.id);
    setCaMarkInput(course.caMark !== null ? String(course.caMark) : '');
    setCaMaxInput(String(course.caMaxMark || 30));
    setCaNoteInput(course.caNotes ?? '');
  };

  const handleSaveCa = async (courseId: string) => {
    if (!selectedStudentId) return;
    setSavingCa(true);
    setNotice(null);
    try {
      const caMark = caMarkInput.trim() === '' ? null : Number(caMarkInput);
      const caMaxMark = Number(caMaxInput) || 30;
      const res = await apiRequest<{ course: EnrolledCourseDTO }>(
        `/api/academics/students/${selectedStudentId}/courses/${courseId}/ca`,
        {
          method: 'PUT',
          body: JSON.stringify({
            caMark,
            caMaxMark,
            note: caNoteInput.trim() || null,
          }),
        },
      );
      setCourses((prev) => prev.map((c) => (c.id === courseId ? res.course : c)));
      setEditingCaId(null);
      setOutlook(null);
      setCaHistoryMap((prev) => {
        const next = { ...prev };
        delete next[courseId];
        return next;
      });
      setNotice({ tone: 'success', text: `CA mark updated for ${res.course.courseCode}.` });
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Could not save CA mark.',
      });
    } finally {
      setSavingCa(false);
    }
  };

  const handleToggleCaHistory = async (courseId: string) => {
    if (caHistoryOpenId === courseId) {
      setCaHistoryOpenId(null);
      return;
    }
    setCaHistoryOpenId(courseId);
    if (!selectedStudentId || caHistoryMap[courseId]) return;
    try {
      const res = await apiRequest<{ history: CourseCaHistoryEntryDTO[] }>(
        `/api/academics/students/${selectedStudentId}/courses/${courseId}/ca-history`,
      );
      setCaHistoryMap((prev) => ({ ...prev, [courseId]: res.history }));
    } catch {
      // Keep UI quiet on minor history fetch failure
    }
  };

  const runPdfExtract = async (file: File, consentConfirmed: boolean) => {
    if (!selectedStudentId) return;
    setPdfLoading(true);
    setNotice(null);
    setPdfConsentPrompt(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      if (consentConfirmed) formData.append('consentConfirmed', 'true');
      const res = await apiRequest<{
        requiresConsent: boolean;
        message?: string;
        courses?: ParsedRegistrationCourseDTO[];
        notice?: string | null;
      }>(`/api/academics/students/${selectedStudentId}/courses/extract-pdf`, {
        method: 'POST',
        body: formData,
      });

      if (res.requiresConsent) {
        setPdfConsentPrompt(
          res.message ?? 'This PDF looks scanned. Confirm to send it to the AI provider?',
        );
        return;
      }

      setPdfDrafts(res.courses ?? []);
      setPdfDraftNotice(res.notice ?? null);
      if (!res.courses || res.courses.length === 0) {
        setNotice({ tone: 'warn', text: 'No courses were found in that PDF. Try adding them manually.' });
      }
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Could not read registration PDF.',
      });
    } finally {
      setPdfLoading(false);
    }
  };

  const handlePdfFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setPdfFile(file);
    void runPdfExtract(file, false);
  };

  const handleSavePdfDrafts = async () => {
    if (!selectedStudentId || pdfDrafts.length === 0) return;
    setSavingPdfDrafts(true);
    setNotice(null);
    try {
      await apiRequest(`/api/academics/students/${selectedStudentId}/courses/batch`, {
        method: 'POST',
        body: JSON.stringify({
          academicYear: profile?.academicYear || academicYear || defaultAcademicYear(),
          semester: profile?.semester || semester || 'First Semester',
          source: 'pdf',
          isUpcomingPreview: pdfDraftIsPreview,
          courses: pdfDrafts.filter((d) => d.courseCode.trim() && d.courseName.trim()),
        }),
      });
      setPdfDrafts([]);
      setPdfFile(null);
      setPdfDraftNotice(null);
      setPdfDraftIsPreview(false);
      setOutlook(null);
      setNotice({ tone: 'success', text: 'Courses imported from registration PDF.' });
      onYearsUpdated?.();
      void loadAcademicsData(selectedStudentId);
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Could not save imported courses.',
      });
    } finally {
      setSavingPdfDrafts(false);
    }
  };

  const handleSaveYearHistory = async (targetYear: string) => {
    if (!selectedStudentId || !canEdit) return;
    setSavingYearHist(true);
    setNotice(null);
    try {
      const slug = encodeURIComponent(targetYear.replace('/', '-'));
      await apiRequest(`/api/academics/students/${selectedStudentId}/year-history/${slug}`, {
        method: 'PUT',
        body: JSON.stringify({
          programLevel: yrLevelInput.trim() || null,
          department: yrDeptInput.trim() || null,
        }),
      });
      setEditingYearRow(null);
      setNotice({ tone: 'success', text: `Saved ${targetYear} level and department.` });
      onYearsUpdated?.();
      void loadAcademicsData(selectedStudentId);
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Could not update year history.',
      });
    } finally {
      setSavingYearHist(false);
    }
  };

  const activeTermCourses = courses.filter((c) => {
    if (c.isUpcomingPreview) return false;
    if (profile?.academicYear && profile?.semester) {
      return c.academicYear === profile.academicYear && c.semester === profile.semester;
    }
    return true;
  });
  const previewCourses = courses.filter((c) => c.isUpcomingPreview);
  const openResitCount = attemptHistory.filter((a) => !a.isResolved).length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Academics
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {isParent
              ? 'Read-only view of enrolled courses, resits, and academic outlook.'
              : 'Your program profile, active semester courses, CA marks, resits, and AI outlook.'}
          </p>
        </div>

        {currentUser.role !== 'student' && students.length > 0 && (
          <div className="w-full sm:w-64">
            <label htmlFor="academics-student-select" className="sr-only">
              Select student
            </label>
            <select
              id="academics-student-select"
              value={selectedStudentId}
              onChange={(e) => setSelectedStudentId(e.target.value)}
              className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            >
              {students.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.displayName} (@{s.username})
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {notice && (
        <div
          role="status"
          className={`flex items-start gap-2.5 rounded-2xl border p-4 text-sm ${
            notice.tone === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200'
              : notice.tone === 'warn'
                ? 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200'
                : 'border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200'
          }`}
        >
          {notice.tone === 'success' ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          ) : (
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          )}
          <span className="flex-1">{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-xs font-medium underline underline-offset-2"
          >
            Dismiss
          </button>
        </div>
      )}

      {error && (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-5 text-sm text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
          {error}
        </div>
      )}

      {loading ? (
        <div className="space-y-4" aria-busy="true">
          <div className="h-28 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/70" />
          <div className="h-44 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/70" />
        </div>
      ) : (
        <>
          {/* Profile & Active Term Card */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0 space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  <GraduationCap className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  <span>
                    {profile?.academicYear && profile?.semester
                      ? `${profile.academicYear} · ${profile.semester}`
                      : 'Active Term Not Set'}
                  </span>
                </div>
                <p className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {profile?.department
                    ? `${profile.department}${profile.programLevel ? ` · ${profile.programLevel}` : ''}`
                    : 'Add your department and level so AI understands your curriculum'}
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  {[profile?.institution, profile?.faculty, profile?.specialization]
                    .filter(Boolean)
                    .join(' · ') || 'No institution or specialization added yet.'}
                </p>
                {profile?.effectiveHoliday.isHoliday && (
                  <p className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-amber-800 dark:text-amber-300">
                    <SunMedium className="h-4 w-4" aria-hidden="true" />
                    <span>{profile.effectiveHoliday.label}</span>
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {!isPastYearView && onOpenPlanner && currentUser.role === 'student' && (
                  <button
                    type="button"
                    onClick={onOpenPlanner}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-200 px-3.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <CalendarRange className="h-4 w-4" aria-hidden="true" />
                    Planner
                  </button>
                )}
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => setShowProfileEditor((v) => !v)}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#0F2942] px-4 text-xs font-semibold text-white hover:bg-[#163a5c] dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
                  >
                    {showProfileEditor ? 'Close' : currentUser.role === 'admin' ? 'Edit / Override Term' : 'Edit Profile & Term'}
                  </button>
                )}
              </div>
            </div>

            {canEdit && (
              <div className="mt-4 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/60">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-12 lg:items-end">
                  <div className="lg:col-span-2">
                    <label
                      htmlFor="quick-level"
                      className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400"
                    >
                      Level / Year
                    </label>
                    <select
                      id="quick-level"
                      value={programLevel}
                      onChange={(e) => setProgramLevel(e.target.value)}
                      className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    >
                      <option value="">Not set</option>
                      {LEVEL_PRESETS.map((lvl) => (
                        <option key={lvl} value={lvl}>
                          {lvl === 'Masters' ? 'Masters' : `Level ${lvl}`}
                        </option>
                      ))}
                      {programLevel &&
                        !LEVEL_PRESETS.includes(programLevel as (typeof LEVEL_PRESETS)[number]) && (
                          <option value={programLevel}>{programLevel}</option>
                        )}
                    </select>
                  </div>

                  <div className="lg:col-span-2">
                    <label
                      htmlFor="quick-year"
                      className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400"
                    >
                      Academic Year
                    </label>
                    <input
                      id="quick-year"
                      type="text"
                      list="academics-year-presets"
                      value={academicYear}
                      onChange={(e) => {
                        const val = e.target.value;
                        setAcademicYear(val);
                        if (normalizeYearKeyUi(val)) {
                          applyTermSelectionDates(val, semester);
                        }
                      }}
                      placeholder="2025/2026"
                      className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-2.5 font-mono text-xs text-slate-900 tabular-nums dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    />
                    <datalist id="academics-year-presets">
                      {academicYearPresets().map((y) => (
                        <option key={y} value={y} />
                      ))}
                    </datalist>
                  </div>

                  <div className="lg:col-span-3">
                    <span className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                      Active Semester
                    </span>
                    <div
                      role="group"
                      aria-label="Quick semester switch"
                      className="grid grid-cols-2 gap-1 rounded-xl border border-slate-200 bg-slate-100 p-0.5 dark:border-slate-700 dark:bg-slate-900"
                    >
                      {(['First Semester', 'Second Semester'] as const).map((semOption) => (
                        <button
                          key={semOption}
                          type="button"
                          onClick={() => {
                            setSemester(semOption);
                            applyTermSelectionDates(academicYear, semOption);
                          }}
                          className={`min-h-[36px] rounded-lg px-2 text-[11px] font-semibold transition-colors ${
                            semester === semOption
                              ? 'bg-[#0F2942] text-white shadow-xs dark:bg-blue-500 dark:text-slate-950'
                              : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                          }`}
                        >
                          {semOption === 'First Semester' ? '1st Semester' : '2nd Semester'}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="lg:col-span-2">
                    <label
                      htmlFor="quick-start"
                      className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400"
                    >
                      Term Start
                    </label>
                    <input
                      id="quick-start"
                      type="date"
                      value={termStartDate}
                      onChange={(e) => setTermStartDate(e.target.value)}
                      className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-2 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    />
                  </div>

                  <div className="lg:col-span-2">
                    <label
                      htmlFor="quick-end"
                      className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400"
                    >
                      Term End
                    </label>
                    <input
                      id="quick-end"
                      type="date"
                      value={termEndDate}
                      onChange={(e) => setTermEndDate(e.target.value)}
                      className="min-h-[40px] w-full rounded-xl border border-slate-200 bg-white px-2 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    />
                  </div>

                  <div className="lg:col-span-1">
                    <button
                      type="button"
                      disabled={savingQuickTerm}
                      onClick={() => void handleSaveQuickTerm()}
                      className="min-h-[40px] w-full rounded-xl bg-[#0F2942] px-3 text-xs font-semibold text-white transition-colors hover:bg-[#163a5c] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
                    >
                      {savingQuickTerm ? '...' : 'Apply'}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {showProfileEditor && canEdit && (
              <form
                onSubmit={(e) => void handleSaveProfile(e)}
                className="mt-5 grid grid-cols-1 gap-4 border-t border-slate-100 pt-5 sm:grid-cols-2 lg:grid-cols-3 dark:border-slate-800"
              >
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Institution / University
                  </label>
                  <input
                    type="text"
                    value={institution}
                    onChange={(e) => setInstitution(e.target.value)}
                    placeholder="e.g., University of Buea"
                    className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Faculty / School
                  </label>
                  <input
                    type="text"
                    value={faculty}
                    onChange={(e) => setFaculty(e.target.value)}
                    placeholder="e.g., Faculty of Science"
                    className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Department *
                  </label>
                  <input
                    type="text"
                    value={department}
                    onChange={(e) => setDepartment(e.target.value)}
                    placeholder="e.g., Computer Science"
                    className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Level / Year
                  </label>
                  <input
                    type="text"
                    value={programLevel}
                    onChange={(e) => setProgramLevel(e.target.value)}
                    placeholder="e.g., Level 200"
                    className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Specialization / Option
                  </label>
                  <input
                    type="text"
                    value={specialization}
                    onChange={(e) => setSpecialization(e.target.value)}
                    placeholder="Optional track"
                    className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Academic Year
                  </label>
                  <input
                    type="text"
                    value={academicYear}
                    onChange={(e) => {
                      const val = e.target.value;
                      setAcademicYear(val);
                      if (normalizeYearKeyUi(val)) {
                        applyTermSelectionDates(val, semester);
                      }
                    }}
                    placeholder="2026/2027"
                    className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-mono tabular-nums dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Active Semester
                  </label>
                  <select
                    value={semester}
                    onChange={(e) => {
                      const nextSem = e.target.value as SemesterName;
                      setSemester(nextSem);
                      applyTermSelectionDates(academicYear, nextSem);
                    }}
                    className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  >
                    <option value="First Semester">First Semester</option>
                    <option value="Second Semester">Second Semester</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Term Start Date
                  </label>
                  <input
                    type="date"
                    value={termStartDate}
                    onChange={(e) => setTermStartDate(e.target.value)}
                    className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-mono dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Term End Date
                  </label>
                  <input
                    type="date"
                    value={termEndDate}
                    onChange={(e) => setTermEndDate(e.target.value)}
                    className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-mono dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Holiday Mode
                  </label>
                  <select
                    value={holidayModeOverride}
                    onChange={(e) => setHolidayModeOverride(e.target.value as HolidayModeOverride)}
                    className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  >
                    <option value="auto">Auto (past term end date)</option>
                    <option value="on">Force On (Holiday Plan)</option>
                    <option value="off">Force Off (Active Term)</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Holiday Focus (optional)
                  </label>
                  <select
                    value={holidayKindOverride}
                    onChange={(e) => setHolidayKindOverride(e.target.value as HolidayKind | '')}
                    className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  >
                    <option value="">Auto from semester</option>
                    <option value="sem1_to_sem2">Sem 1 → Sem 2 Break</option>
                    <option value="end_of_year">End-of-Year Holiday</option>
                  </select>
                </div>
                <div className="sm:col-span-2 lg:col-span-3">
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Academic Goals (private from parent AI brief)
                  </label>
                  <textarea
                    rows={2}
                    value={academicGoals}
                    onChange={(e) => setAcademicGoals(e.target.value)}
                    placeholder="e.g., Aim for 3.5+ GPA and strengthen algorithms before Level 300"
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div className="flex items-center justify-end gap-2 sm:col-span-2 lg:col-span-3">
                  <button
                    type="button"
                    onClick={() => setShowProfileEditor(false)}
                    className="min-h-[44px] rounded-xl border border-slate-200 px-4 text-sm font-medium text-slate-700 dark:border-slate-700 dark:text-slate-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingProfile}
                    className="min-h-[44px] rounded-xl bg-[#0F2942] px-5 text-sm font-semibold text-white hover:bg-[#163a5c] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950"
                  >
                    {savingProfile ? 'Saving...' : 'Save profile'}
                  </button>
                </div>
              </form>
            )}
          </section>

          {/* Collapsible Academic Year History (2015/2016..current Level & Department) */}
          {yearRecords.length > 0 && (
            <section className="rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
              <button
                type="button"
                onClick={() => setShowYearHistory((v) => !v)}
                aria-expanded={showYearHistory}
                className="flex min-h-[48px] w-full items-center justify-between gap-3 px-5 py-3 text-left"
              >
                <div className="flex items-center gap-2">
                  <History className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Academic Year History (Level &amp; Department)
                  </span>
                  <span className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                    {yearRecords.filter((y) => y.hasRecords || y.isCurrent).length} active
                  </span>
                </div>
                {showYearHistory ? (
                  <ChevronUp className="h-4 w-4 text-slate-500" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-slate-500" aria-hidden="true" />
                )}
              </button>

              {showYearHistory && (
                <div className="space-y-3 border-t border-slate-100 px-5 py-4 dark:border-slate-800">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
                    <span>
                      Track which level and department applied in each academic year (past years backfill cleanly unless customized).
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowAllYearHistoryRows((v) => !v)}
                      className="font-semibold text-[#0F2942] hover:underline dark:text-blue-400"
                    >
                      {showAllYearHistoryRows ? 'Show years with records only' : 'Show all years (2015/2016+)'}
                    </button>
                  </div>

                  <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                    {(showAllYearHistoryRows
                      ? yearRecords
                      : yearRecords.filter((y) => y.hasRecords || y.isCurrent || y.source === 'manual')
                    ).map((yr) => {
                      const isEditingRow = editingYearRow === yr.academicYear;
                      return (
                        <div key={yr.academicYear} className="px-4 py-3 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                                {yr.academicYear}
                              </span>
                              {yr.isCurrent && (
                                <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                                  Current
                                </span>
                              )}
                              {!yr.isCurrent && yr.hasRecords && (
                                <span className="text-[11px] font-medium text-blue-700 dark:text-blue-400">
                                  Has records
                                </span>
                              )}
                              <span className="text-slate-600 dark:text-slate-300">
                                {yr.programLevel ? `Level ${yr.programLevel}` : 'Level not set'}
                                {' · '}
                                {yr.department || 'Department not set'}
                              </span>
                            </div>

                            {canEdit && !yr.isCurrent && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (isEditingRow) {
                                    setEditingYearRow(null);
                                  } else {
                                    setEditingYearRow(yr.academicYear);
                                    setYrLevelInput(yr.programLevel ?? '');
                                    setYrDeptInput(yr.department ?? profile?.department ?? '');
                                  }
                                }}
                                className="min-h-[34px] rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                              >
                                {isEditingRow ? 'Cancel' : 'Edit'}
                              </button>
                            )}
                          </div>

                          {isEditingRow && canEdit && (
                            <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-3">
                              <input
                                type="text"
                                value={yrLevelInput}
                                onChange={(e) => setYrLevelInput(e.target.value)}
                                placeholder="Level (e.g. 200)"
                                className="min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                              />
                              <input
                                type="text"
                                value={yrDeptInput}
                                onChange={(e) => setYrDeptInput(e.target.value)}
                                placeholder="Department"
                                className="min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                              />
                              <button
                                type="button"
                                disabled={savingYearHist}
                                onClick={() => void handleSaveYearHistory(yr.academicYear)}
                                className="min-h-[38px] rounded-lg bg-[#0F2942] px-3 text-xs font-semibold text-white disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950"
                              >
                                {savingYearHist ? 'Saving...' : 'Save year'}
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Compact Summary Metrics */}
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Active Courses</p>
              <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {activeTermCourses.length}
              </p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Active Credits</p>
              <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {activeTermCourses.reduce((sum, c) => sum + c.creditValue, 0)}
              </p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">CA Logged</p>
              <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {activeTermCourses.filter((c) => c.caMark !== null).length}/{activeTermCourses.length}
              </p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Open Resits</p>
              <p className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {openResitCount}
              </p>
            </div>
          </div>

          {/* Section Switcher */}
          <div
            className={`grid gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1 dark:border-slate-800 dark:bg-slate-900 ${
              isPastYearView ? 'grid-cols-2' : 'grid-cols-3'
            }`}
            role="tablist"
            aria-label="Academics sections"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'courses'}
              onClick={() => setActiveTab('courses')}
              className={`min-h-[44px] rounded-lg text-xs font-semibold transition-colors sm:text-sm ${
                activeTab === 'courses'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Courses & CA
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'resits'}
              onClick={() => setActiveTab('resits')}
              className={`min-h-[44px] rounded-lg text-xs font-semibold transition-colors sm:text-sm ${
                activeTab === 'resits'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Resits History
            </button>
            {!isPastYearView && (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'outlook'}
                onClick={() => setActiveTab('outlook')}
                className={`min-h-[44px] rounded-lg text-xs font-semibold transition-colors sm:text-sm ${
                  activeTab === 'outlook'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                AI Outlook
              </button>
            )}
          </div>

          {/* SECTION 1: Enrolled Courses, Registration PDF Import & CA Tracking */}
          {activeTab === 'courses' && (
            <section className="space-y-4">
              {canEdit && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAddCourse((v) => !v)}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#0F2942] px-4 text-sm font-semibold text-white hover:bg-[#163a5c] dark:bg-blue-500 dark:text-slate-950"
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    Add course
                  </button>
                  <input
                    ref={pdfInputRef}
                    type="file"
                    accept="application/pdf,.pdf"
                    onChange={handlePdfFileChange}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={pdfLoading}
                    onClick={() => pdfInputRef.current?.click()}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <FileUp className="h-4 w-4" aria-hidden="true" />
                    {pdfLoading ? 'Reading PDF...' : 'Upload Form B PDF'}
                  </button>
                  <button
                    type="button"
                    disabled={syncingCarryOvers}
                    onClick={() => void handleSyncCarryOvers()}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <RefreshCw className={`h-4 w-4 ${syncingCarryOvers ? 'animate-spin' : ''}`} aria-hidden="true" />
                    {syncingCarryOvers ? 'Syncing...' : 'Sync carry-overs'}
                  </button>
                </div>
              )}

              {pdfConsentPrompt && pdfFile && (
                <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                  <p>{pdfConsentPrompt}</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={pdfLoading}
                      onClick={() => void runPdfExtract(pdfFile, true)}
                      className="min-h-[40px] rounded-xl bg-amber-700 px-4 text-xs font-semibold text-white hover:bg-amber-800"
                    >
                      Yes, send scanned PDF
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPdfConsentPrompt(null);
                        setPdfFile(null);
                      }}
                      className="min-h-[40px] rounded-xl border border-amber-300 px-4 text-xs font-medium"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {pdfDrafts.length > 0 && (
                <div className="space-y-3 rounded-2xl border border-blue-200 bg-blue-50/70 p-4 dark:border-blue-900/60 dark:bg-blue-950/30">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        Review imported courses ({pdfDrafts.length})
                      </h3>
                      {pdfDraftNotice && (
                        <p className="text-xs text-slate-600 dark:text-slate-400">{pdfDraftNotice}</p>
                      )}
                    </div>
                    <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                      <input
                        type="checkbox"
                        checked={pdfDraftIsPreview}
                        onChange={(e) => setPdfDraftIsPreview(e.target.checked)}
                      />
                      Save as upcoming preview
                    </label>
                  </div>

                  <div className="space-y-2">
                    {pdfDrafts.map((row, idx) => (
                      <div
                        key={`${row.courseCode}-${idx}`}
                        className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-white p-3 sm:grid-cols-12 dark:border-slate-700 dark:bg-slate-900"
                      >
                        <input
                          value={row.courseCode}
                          onChange={(e) =>
                            setPdfDrafts((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, courseCode: e.target.value.toUpperCase() } : r,
                              ),
                            )
                          }
                          placeholder="Code"
                          className="min-h-[40px] rounded-lg border border-slate-200 px-2.5 font-mono text-xs sm:col-span-2 dark:border-slate-700 dark:bg-slate-950"
                        />
                        <input
                          value={row.courseName}
                          onChange={(e) =>
                            setPdfDrafts((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, courseName: e.target.value } : r)),
                            )
                          }
                          placeholder="Course name"
                          className="min-h-[40px] rounded-lg border border-slate-200 px-2.5 text-xs sm:col-span-5 dark:border-slate-700 dark:bg-slate-950"
                        />
                        <input
                          type="number"
                          step="0.5"
                          min="0"
                          max="30"
                          value={row.creditValue}
                          onChange={(e) =>
                            setPdfDrafts((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, creditValue: Number(e.target.value) || 0 } : r,
                              ),
                            )
                          }
                          className="min-h-[40px] rounded-lg border border-slate-200 px-2.5 font-mono text-xs sm:col-span-2 dark:border-slate-700 dark:bg-slate-950"
                        />
                        <select
                          value={row.enrollmentType}
                          onChange={(e) =>
                            setPdfDrafts((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, enrollmentType: e.target.value as EnrollmentType } : r,
                              ),
                            )
                          }
                          className="min-h-[40px] rounded-lg border border-slate-200 px-2 text-xs sm:col-span-2 dark:border-slate-700 dark:bg-slate-950"
                        >
                          <option value="regular">Regular</option>
                          <option value="resit">Resit</option>
                          <option value="carry_over">Carry-over</option>
                        </select>
                        <button
                          type="button"
                          onClick={() => setPdfDrafts((prev) => prev.filter((_, i) => i !== idx))}
                          className="flex min-h-[40px] items-center justify-center rounded-lg text-rose-600 hover:bg-rose-50 sm:col-span-1 dark:hover:bg-rose-950/40"
                          aria-label="Remove row"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>

                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setPdfDrafts([]);
                        setPdfFile(null);
                      }}
                      className="min-h-[40px] rounded-xl border border-slate-200 bg-white px-4 text-xs font-medium dark:border-slate-700 dark:bg-slate-900"
                    >
                      Discard
                    </button>
                    <button
                      type="button"
                      disabled={savingPdfDrafts}
                      onClick={() => void handleSavePdfDrafts()}
                      className="min-h-[40px] rounded-xl bg-[#0F2942] px-4 text-xs font-semibold text-white disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950"
                    >
                      {savingPdfDrafts ? 'Saving...' : 'Save courses'}
                    </button>
                  </div>
                </div>
              )}

              {showAddCourse && canEdit && (
                <form
                  onSubmit={(e) => void handleAddCourse(e)}
                  className="grid grid-cols-1 gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:grid-cols-2 lg:grid-cols-6 dark:border-slate-800 dark:bg-slate-900"
                >
                  <input
                    required
                    value={newCode}
                    onChange={(e) => setNewCode(e.target.value.toUpperCase())}
                    placeholder="Course code (e.g., CSC201)"
                    className="min-h-[44px] rounded-xl border border-slate-200 px-3 font-mono text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                  <input
                    required
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="Course title"
                    className="min-h-[44px] rounded-xl border border-slate-200 px-3 text-sm lg:col-span-2 dark:border-slate-700 dark:bg-slate-950"
                  />
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    max="30"
                    value={newCredits}
                    onChange={(e) => setNewCredits(e.target.value)}
                    placeholder="Credits"
                    className="min-h-[44px] rounded-xl border border-slate-200 px-3 font-mono text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                  <select
                    value={newType}
                    onChange={(e) => setNewType(e.target.value as EnrollmentType)}
                    className="min-h-[44px] rounded-xl border border-slate-200 px-3 text-sm dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="regular">Regular</option>
                    <option value="resit">Resit</option>
                    <option value="carry_over">Carry-over</option>
                  </select>
                  <button
                    type="submit"
                    disabled={savingCourse}
                    className="min-h-[44px] rounded-xl bg-[#0F2942] px-4 text-sm font-semibold text-white disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950"
                  >
                    {savingCourse ? 'Saving...' : 'Save'}
                  </button>
                  <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600 sm:col-span-2 lg:col-span-6 dark:text-slate-400">
                    <input
                      value={newOriginSem}
                      onChange={(e) => setNewOriginSem(e.target.value)}
                      placeholder="Original semester (optional, e.g., 2025/2026 First Semester)"
                      className="min-h-[38px] w-full max-w-sm rounded-lg border border-slate-200 px-2.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                    />
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={newIsPreview}
                        onChange={(e) => setNewIsPreview(e.target.checked)}
                      />
                      Upcoming semester preview (Holiday Plan)
                    </label>
                  </div>
                </form>
              )}

              {activeTermCourses.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center dark:border-slate-700 dark:bg-slate-900">
                  <BookOpen className="mx-auto h-7 w-7 text-slate-400" aria-hidden="true" />
                  <p className="mt-2 text-sm font-medium text-slate-900 dark:text-slate-100">
                    {isPastYearView ? 'No records for this year' : 'No active semester courses yet'}
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    {isPastYearView
                      ? `No enrolled courses were recorded for ${viewYear ?? 'this academic year'}.`
                      : 'Add your current courses manually or upload your Form B registration PDF so the planner focuses only on this term.'}
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {activeTermCourses.map((course) => {
                    const isEditingCa = editingCaId === course.id;
                    const historyOpen = caHistoryOpenId === course.id;
                    const caHist = caHistoryMap[course.id] ?? [];
                    return (
                      <article
                        key={course.id}
                        className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-baseline gap-2">
                              <span className="font-mono text-sm font-bold text-[#0F2942] dark:text-blue-400">
                                {course.courseCode}
                              </span>
                              <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                                {course.courseName}
                              </span>
                              <span className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                                {course.creditValue} cr
                              </span>
                              {course.enrollmentType !== 'regular' && (
                                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                                  {enrollmentTypeLabel(course.enrollmentType)}
                                </span>
                              )}
                              {course.originSemesterLabel && course.enrollmentType !== 'regular' && (
                                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                  from {course.originSemesterLabel}
                                </span>
                              )}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-400">
                              <span className="font-mono tabular-nums">
                                CA:{' '}
                                {course.caMark !== null
                                  ? `${course.caMark}/${course.caMaxMark}`
                                  : 'Not posted'}
                              </span>
                              <span className={`font-semibold ${riskTextClass(course.riskLevel)}`}>
                                {riskLabel(course.riskLevel)}
                              </span>
                              {course.riskReasons[0] && (
                                <span className="text-slate-500 dark:text-slate-400">
                                  · {course.riskReasons[0]}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            {canEdit && course.enrollmentType === 'carry_over' && (
                              <button
                                type="button"
                                disabled={movingCourseId === course.id}
                                onClick={() => void handleMoveCourseSemester(course)}
                                className="min-h-[38px] rounded-lg border border-amber-300 bg-amber-50 px-3 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-60 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200 dark:hover:bg-amber-900/50"
                              >
                                {movingCourseId === course.id
                                  ? 'Moving...'
                                  : course.semester === 'First Semester'
                                    ? 'Move to Second Semester'
                                    : 'Move to First Semester'}
                              </button>
                            )}
                            {canEdit && (
                              <button
                                type="button"
                                onClick={() =>
                                  isEditingCa ? setEditingCaId(null) : handleOpenCaEdit(course)
                                }
                                className="min-h-[38px] rounded-lg border border-slate-200 px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                              >
                                {isEditingCa ? 'Cancel' : course.caMark !== null ? 'Update CA' : 'Log CA'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleToggleCaHistory(course.id)}
                              className="inline-flex min-h-[38px] items-center gap-1 rounded-lg px-2.5 text-xs font-medium text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                            >
                              <History className="h-3.5 w-3.5" aria-hidden="true" />
                              {historyOpen ? (
                                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                              ) : (
                                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                            </button>
                            {canEdit && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteCourse(course.id)}
                                className="inline-flex min-h-[38px] items-center justify-center rounded-lg px-2.5 text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                                aria-label={`Remove ${course.courseCode}`}
                              >
                                <Trash2 className="h-4 w-4" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        </div>

                        {isEditingCa && canEdit && (
                          <div className="mt-3 grid grid-cols-1 gap-2 border-t border-slate-100 pt-3 sm:grid-cols-4 dark:border-slate-800">
                            <input
                              type="number"
                              step="0.5"
                              min="0"
                              max={caMaxInput || '100'}
                              value={caMarkInput}
                              onChange={(e) => setCaMarkInput(e.target.value)}
                              placeholder="CA mark"
                              className="min-h-[40px] rounded-lg border border-slate-200 px-3 font-mono text-sm dark:border-slate-700 dark:bg-slate-950"
                            />
                            <input
                              type="number"
                              step="1"
                              min="1"
                              max="100"
                              value={caMaxInput}
                              onChange={(e) => setCaMaxInput(e.target.value)}
                              placeholder="Out of (e.g., 30)"
                              className="min-h-[40px] rounded-lg border border-slate-200 px-3 font-mono text-sm dark:border-slate-700 dark:bg-slate-950"
                            />
                            <input
                              value={caNoteInput}
                              onChange={(e) => setCaNoteInput(e.target.value)}
                              placeholder="Note (optional)"
                              className="min-h-[40px] rounded-lg border border-slate-200 px-3 text-sm dark:border-slate-700 dark:bg-slate-950"
                            />
                            <button
                              type="button"
                              disabled={savingCa}
                              onClick={() => void handleSaveCa(course.id)}
                              className="min-h-[40px] rounded-lg bg-[#0F2942] px-4 text-xs font-semibold text-white disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950"
                            >
                              {savingCa ? 'Saving...' : 'Save CA'}
                            </button>
                          </div>
                        )}

                        {historyOpen && (
                          <div className="mt-3 border-t border-slate-100 pt-3 text-xs dark:border-slate-800">
                            {caHist.length === 0 ? (
                              <p className="text-slate-500 dark:text-slate-400">No CA changes recorded yet.</p>
                            ) : (
                              <ul className="space-y-1.5">
                                {caHist.map((h) => (
                                  <li
                                    key={h.id}
                                    className="flex flex-wrap items-center justify-between gap-2 text-slate-600 dark:text-slate-400"
                                  >
                                    <span className="font-mono tabular-nums">
                                      {h.previousCaMark ?? '—'} → {h.newCaMark ?? '—'} / {h.caMaxMark}
                                      {h.note ? ` · ${h.note}` : ''}
                                    </span>
                                    <span className="text-[11px] text-slate-400">
                                      {formatTimestamp(h.createdAt)}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}

              {previewCourses.length > 0 && (
                <div className="space-y-2 pt-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Upcoming Semester Preview ({previewCourses.length})
                  </h3>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {previewCourses.map((c) => (
                      <div
                        key={c.id}
                        className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm dark:border-slate-800 dark:bg-slate-900"
                      >
                        <div className="min-w-0">
                          <span className="font-mono font-semibold text-[#0F2942] dark:text-blue-400">
                            {c.courseCode}
                          </span>{' '}
                          <span className="text-slate-800 dark:text-slate-200">{c.courseName}</span>
                        </div>
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteCourse(c.id)}
                            className="text-rose-600 hover:opacity-80"
                            aria-label={`Remove preview ${c.courseCode}`}
                          >
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}

          {/* SECTION 2: Cross-Semester Resits & Carry-Overs Attempt Timeline */}
          {activeTab === 'resits' && (
            <section className="space-y-3">
              {attemptHistory.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center dark:border-slate-700 dark:bg-slate-900">
                  <RotateCcw className="mx-auto h-7 w-7 text-slate-400" aria-hidden="true" />
                  <p className="mt-2 text-sm font-medium text-slate-900 dark:text-slate-100">
                    No resits or carry-overs on record
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Courses marked as resit or carry-over, or failed verified results, appear here with full chronological attempt history.
                  </p>
                </div>
              ) : (
                attemptHistory.map((group) => (
                  <article
                    key={group.courseCode}
                    className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div>
                        <span className="font-mono text-sm font-bold text-[#0F2942] dark:text-blue-400">
                          {group.courseCode}
                        </span>{' '}
                        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {group.courseName}
                        </span>
                        <span className="ml-2 font-mono text-xs text-slate-500 tabular-nums">
                          {group.creditValue} cr · {group.kind === 'carry_over' ? 'Carry-over' : 'Resit'}
                        </span>
                      </div>
                      <span
                        className={`text-xs font-semibold ${
                          group.isResolved
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {group.effectiveStatus === 'passed'
                          ? 'Passed'
                          : group.effectiveStatus === 'registered'
                            ? 'Registered'
                            : 'Pending'}
                      </span>
                    </div>

                    <ol className="mt-3 space-y-2 border-l-2 border-slate-200 pl-4 dark:border-slate-700">
                      {group.attempts.map((a, idx) => (
                        <li key={`${group.courseCode}-${idx}`} className="text-xs">
                          <div className="flex flex-wrap items-baseline justify-between gap-2">
                            <span className="font-medium text-slate-800 dark:text-slate-200">
                              {a.semesterLabel} · {enrollmentTypeLabel(a.attemptType)}
                            </span>
                            <span className="font-mono text-slate-600 tabular-nums dark:text-slate-400">
                              {a.grade ? `Grade ${a.grade}` : a.statusLabel}
                              {a.finalMark !== null ? ` (${a.finalMark})` : ''}
                            </span>
                          </div>
                        </li>
                      ))}
                    </ol>
                  </article>
                ))
              )}
            </section>
          )}

          {/* SECTION 3: Unified AI Academic Outlook & Holiday Prep */}
          {!isPastYearView && activeTab === 'outlook' && (
            <section className="space-y-4">
              {!isParent && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        { id: 'term_outlook', label: 'Current Term Outlook' },
                        { id: 'sem2_prep', label: 'Sem 2 Prep' },
                        { id: 'end_of_year_review', label: 'Year-End Review' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setOutlookScope(opt.id);
                          void loadOutlook(opt.id, false);
                        }}
                        className={`min-h-[40px] rounded-xl px-3.5 text-xs font-semibold transition-colors ${
                          outlookScope === opt.id
                            ? 'bg-[#0F2942] text-white dark:bg-blue-500 dark:text-slate-950'
                            : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    disabled={outlookLoading}
                    onClick={() => void loadOutlook(outlookScope, true)}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${outlookLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
                    Refresh
                  </button>
                </div>
              )}

              {/* Transparent read-only context summary */}
              {contextSources.length > 0 && (
                <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
                    <Compass className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                    <span>Signals included (read-only, names and matricules removed)</span>
                  </div>
                  <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    {contextSources.map((src) => (
                      <div key={src.label} className="text-xs text-slate-600 dark:text-slate-400">
                        <span className="font-semibold text-slate-800 dark:text-slate-200">
                          {src.label}:
                        </span>{' '}
                        {src.detail}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {outlookLoading ? (
                <div className="h-44 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/70" />
              ) : outlook ? (
                <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span className="inline-flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-300">
                      <Sparkles className="h-3.5 w-3.5 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                      {outlook.usedAi
                        ? `AI response · ${outlook.providerName ?? 'Provider'}${outlook.model ? ` (${outlook.model})` : ''}`
                        : 'Local rule-based summary'}
                      {outlook.cached ? ' · Cached' : ''}
                    </span>
                    <span>{formatTimestamp(outlook.generatedAt)}</span>
                  </div>

                  {outlook.notice && (
                    <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                      {outlook.notice}
                    </p>
                  )}

                  {outlook.scope === 'term_outlook' && (() => {
                    const p = outlook.payload as AcademicOutlookPayload;
                    return (
                      <div className="space-y-5">
                        <p className="text-sm leading-relaxed text-slate-800 dark:text-slate-200">
                          {p.summary}
                        </p>

                        {p.priorityRisks.length > 0 && (
                          <div className="space-y-2">
                            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                              Early Risk Priorities
                            </h3>
                            <div className="space-y-2">
                              {p.priorityRisks.map((r, i) => (
                                <div
                                  key={`${r.courseCode}-${i}`}
                                  className="rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-800"
                                >
                                  <div className="flex items-center gap-2">
                                    <AlertTriangle className={`h-4 w-4 ${riskTextClass(r.level)}`} aria-hidden="true" />
                                    <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                                      {r.courseCode}
                                    </span>
                                    <span className={`text-xs font-semibold ${riskTextClass(r.level)}`}>
                                      {riskLabel(r.level)}
                                    </span>
                                  </div>
                                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                                    {r.reason}
                                  </p>
                                  <p className="mt-1 text-xs font-medium text-slate-800 dark:text-slate-200">
                                    Next step: {r.nextAction}
                                  </p>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {p.nextTermFoundations.length > 0 && (
                          <div className="space-y-2">
                            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                              Key Foundations for Next Semester / Year
                            </h3>
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                              {p.nextTermFoundations.map((f, i) => (
                                <div
                                  key={`${f.courseOrTopic}-${i}`}
                                  className="rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-800"
                                >
                                  <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                                    {f.courseOrTopic}
                                  </p>
                                  <p className="mt-1 text-slate-600 dark:text-slate-400">
                                    {f.whyImportant}
                                  </p>
                                  <p className="mt-1.5 font-medium text-slate-800 dark:text-slate-200">
                                    Prep: {f.prepIdea}
                                  </p>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {p.actionSteps.length > 0 && (
                          <div className="space-y-1.5">
                            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                              Recommended Actions
                            </h3>
                            <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700 dark:text-slate-300">
                              {p.actionSteps.map((s, i) => (
                                <li key={i}>{s}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {(outlook.scope === 'sem2_prep' || outlook.scope === 'end_of_year_review') &&
                    (() => {
                      const p = outlook.payload as HolidayPrepPayload;
                      return (
                        <div className="space-y-4">
                          <div>
                            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                              {p.headline}
                            </h3>
                            <p className="mt-1 text-sm text-slate-700 dark:text-slate-300">
                              {p.strategyNote}
                            </p>
                          </div>
                          {p.suggestedCourses.length > 0 && (
                            <div className="space-y-2">
                              <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                                Priority Courses
                              </h4>
                              <div className="space-y-2">
                                {p.suggestedCourses.map((c, i) => (
                                  <div
                                    key={i}
                                    className="rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-800"
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                                        {c.courseCodeOrName}
                                      </span>
                                      <span className="text-xs font-medium capitalize text-slate-500">
                                        {c.priority}
                                      </span>
                                    </div>
                                    <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                                      {c.why}
                                    </p>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                          {p.prepTopics.length > 0 && (
                            <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700 dark:text-slate-300">
                              {p.prepTopics.map((t, i) => (
                                <li key={i}>{t}</li>
                              ))}
                            </ul>
                          )}
                        </div>
                      );
                    })()}

                  {outlook.scope === 'parent_brief' && (() => {
                    const p = outlook.payload as ParentBriefPayload;
                    return (
                      <div className="space-y-4">
                        <p className="text-sm leading-relaxed text-slate-800 dark:text-slate-200">
                          {p.summary}
                        </p>
                        {p.strengths.length > 0 && (
                          <div>
                            <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                              Strengths
                            </h4>
                            <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-slate-700 dark:text-slate-300">
                              {p.strengths.map((s, i) => (
                                <li key={i}>{s}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {p.focusAreas.length > 0 && (
                          <div>
                            <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                              Focus Areas
                            </h4>
                            <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-slate-700 dark:text-slate-300">
                              {p.focusAreas.map((s, i) => (
                                <li key={i}>{s}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {p.supportTips.length > 0 && (
                          <div>
                            <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                              Support Ideas
                            </h4>
                            <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-slate-700 dark:text-slate-300">
                              {p.supportTips.map((s, i) => (
                                <li key={i}>{s}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {!isParent && onOpenAiTutor && (
                    <div className="pt-2">
                      <button
                        type="button"
                        onClick={onOpenAiTutor}
                        className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-200 px-3.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                        Ask AI Tutor about a topic
                      </button>
                    </div>
                  )}
                </div>
              ) : null}
            </section>
          )}
        </>
      )}
    </div>
  );
}
