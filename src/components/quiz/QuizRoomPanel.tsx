import {
  AlertCircle,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileUp,
  HelpCircle,
  History,
  Play,
  Sparkles,
  Target,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import { formatTimestamp } from '../../lib/format';
import type {
  AiAvailabilitySummary,
  AiUsageStatus,
  QuizDetailDTO,
  QuizMode,
  QuizSummaryDTO,
  QuizWeakTopicDTO,
  StudyNoteDTO,
} from '../../types';

interface QuizRoomPanelProps {
  onOpenPlanner?: () => void;
  onOpenTutor?: () => void;
}

function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function QuizRoomPanel({ onOpenPlanner, onOpenTutor }: QuizRoomPanelProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error' | 'warn'; text: string } | null>(null);

  const [quizzes, setQuizzes] = useState<QuizSummaryDTO[]>([]);
  const [weakTopics, setWeakTopics] = useState<QuizWeakTopicDTO[]>([]);
  const [notes, setNotes] = useState<StudyNoteDTO[]>([]);
  const [availability, setAvailability] = useState<AiAvailabilitySummary | null>(null);
  const [usage, setUsage] = useState<AiUsageStatus | null>(null);
  const [noticeAcknowledged, setNoticeAcknowledged] = useState(true);

  // Generator controls
  const [mode, setMode] = useState<QuizMode>('quick');
  const [selectedNoteIds, setSelectedNoteIds] = useState<string[]>([]);
  const [courseCode, setCourseCode] = useState('');
  const [generating, setGenerating] = useState(false);
  const [uploadingNote, setUploadingNote] = useState(false);
  const noteInputRef = useRef<HTMLInputElement | null>(null);

  // Active quiz taking / review state
  const [activeQuiz, setActiveQuiz] = useState<QuizDetailDTO | null>(null);
  const [answers, setAnswers] = useState<Array<number | null>>([]);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const loadQuizRoom = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<{
        quizzes: QuizSummaryDTO[];
        weakTopics: QuizWeakTopicDTO[];
        notes: StudyNoteDTO[];
        availability: AiAvailabilitySummary;
        usage: AiUsageStatus;
        noticeAcknowledged: boolean;
      }>('/api/quiz');
      setQuizzes(data.quizzes);
      setWeakTopics(data.weakTopics);
      setNotes(data.notes);
      setAvailability(data.availability);
      setUsage(data.usage);
      setNoticeAcknowledged(data.noticeAcknowledged);
      setSelectedNoteIds((prev) => {
        const valid = prev.filter((id) => data.notes.some((n) => n.id === id));
        if (valid.length > 0) return valid;
        return data.notes[0] ? [data.notes[0].id] : [];
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load Quiz Room.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadQuizRoom();
  }, [loadQuizRoom]);

  // Timer for active in-progress quizzes (auto-submits when timed quiz hits 0)
  const submitQuizRef = useRef<((auto?: boolean) => Promise<void>) | null>(null);
  useEffect(() => {
    if (!activeQuiz || activeQuiz.status !== 'in_progress') return;
    const timer = window.setInterval(() => {
      setElapsedSeconds((prev) => {
        const next = prev + 1;
        if (
          activeQuiz.timeLimitSeconds &&
          next >= activeQuiz.timeLimitSeconds &&
          !submitting
        ) {
          window.clearInterval(timer);
          void submitQuizRef.current?.(true);
        }
        return next;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeQuiz, submitting]);

  const handleUploadNote = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingNote(true);
    setNotice(null);
    try {
      const fd = new FormData();
      fd.append('pdf', file);
      const res = await apiRequest<{ note: StudyNoteDTO }>('/api/ai/notes', {
        method: 'POST',
        body: fd,
      });
      setNotes((prev) => [res.note, ...prev]);
      setSelectedNoteIds((prev) => (prev.length < 5 ? [...prev, res.note.id] : prev));
      setNotice({ tone: 'success', text: `Uploaded "${res.note.title}". Ready for quizzes.` });
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Could not upload study note PDF.',
      });
    } finally {
      setUploadingNote(false);
      if (noteInputRef.current) noteInputRef.current.value = '';
    }
  };

  const toggleNoteSelection = (id: string) => {
    setSelectedNoteIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 5) return prev;
      return [...prev, id];
    });
  };

  const handleGenerateQuiz = async () => {
    setGenerating(true);
    setNotice(null);
    try {
      const res = await apiRequest<{ quiz: QuizDetailDTO }>('/api/quiz/generate', {
        method: 'POST',
        body: JSON.stringify({
          mode,
          noteIds: selectedNoteIds,
          courseCode: courseCode.trim() || undefined,
        }),
      });
      setActiveQuiz(res.quiz);
      setAnswers(new Array(res.quiz.questions.length).fill(null));
      setElapsedSeconds(0);
      await loadQuizRoom();
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Could not create quiz.',
      });
    } finally {
      setGenerating(false);
    }
  };

  const handleOpenQuiz = async (id: string) => {
    setNotice(null);
    try {
      const res = await apiRequest<{ quiz: QuizDetailDTO }>(`/api/quiz/${id}`);
      setActiveQuiz(res.quiz);
      setAnswers(new Array(res.quiz.questions.length).fill(null));
      setElapsedSeconds(0);
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Unable to open quiz.',
      });
    }
  };

  const handleSubmitQuiz = useCallback(async (autoSubmitted = false) => {
    if (!activeQuiz || activeQuiz.status === 'completed' || submitting) return;
    setSubmitting(true);
    setNotice(null);
    try {
      const res = await apiRequest<{ quiz: QuizDetailDTO; weakTopics: QuizWeakTopicDTO[] }>(
        `/api/quiz/${activeQuiz.id}/submit`,
        {
          method: 'POST',
          body: JSON.stringify({
            answers,
            durationSeconds: elapsedSeconds,
          }),
        },
      );
      setActiveQuiz(res.quiz);
      setWeakTopics(res.weakTopics);
      setNotice({
        tone: 'success',
        text: autoSubmitted
          ? "Time's up! Your answers were submitted and explained below."
          : 'Quiz graded! Review explanations below. Weak topics feed into your Study Planner.',
      });
      await loadQuizRoom();
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Unable to submit quiz.',
      });
    } finally {
      setSubmitting(false);
    }
  }, [activeQuiz, answers, elapsedSeconds, loadQuizRoom, submitting]);

  submitQuizRef.current = handleSubmitQuiz;

  const handleDeleteQuiz = async (id: string) => {
    try {
      await apiRequest(`/api/quiz/${id}`, { method: 'DELETE' });
      setConfirmDeleteId(null);
      if (activeQuiz?.id === id) setActiveQuiz(null);
      await loadQuizRoom();
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Could not delete quiz.',
      });
    }
  };

  const handleResolveWeakTopic = async (id: string) => {
    try {
      await apiRequest(`/api/quiz/weak-topics/${id}/resolve`, { method: 'POST', body: '{}' });
      setWeakTopics((prev) => prev.filter((t) => t.id !== id));
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof ApiError ? err.message : 'Could not update topic.',
      });
    }
  };

  if (loading && quizzes.length === 0 && notes.length === 0) {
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
        <p className="font-semibold">Unable to load Quiz Room</p>
        <p className="mt-1">{error}</p>
        <button
          type="button"
          onClick={() => void loadQuizRoom()}
          className="mt-4 min-h-[44px] rounded-xl bg-red-900 px-4 text-sm font-medium text-white dark:bg-red-200 dark:text-red-950"
        >
          Retry
        </button>
      </div>
    );
  }

  const aiBlockedReason = !noticeAcknowledged
    ? 'Accept the first-use AI notice in AI Tutor once before generating new quizzes.'
    : availability && !availability.available
      ? 'AI is currently off — you can still review past quizzes and weak topics.'
      : usage && usage.remainingMessages <= 0
        ? `Daily AI limit reached (${usage.dailyLimit}/${usage.dailyLimit}) — review saved attempts below.`
        : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Quiz Room
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Practice quizzes from your uploaded study notes. Practice scores are private and never affect GPA or official results.
          </p>
        </div>
        {usage && (
          <div className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs text-slate-600 tabular-nums dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
            AI uses today: <span className="font-semibold text-slate-900 dark:text-slate-100">{usage.usedMessages}/{usage.dailyLimit}</span>
          </div>
        )}
      </div>

      {notice && (
        <div
          role={notice.tone === 'error' ? 'alert' : 'status'}
          className={`flex items-start gap-2 rounded-2xl border px-4 py-3 text-sm ${
            notice.tone === 'error'
              ? 'border-red-200 bg-red-50 text-red-900 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200'
              : notice.tone === 'warn'
                ? 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200'
                : 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-200'
          }`}
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{notice.text}</span>
        </div>
      )}

      {/* Active Quiz Runner or Review Screen */}
      {activeQuiz && (
        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4 dark:border-slate-800">
            <div>
              <p className="text-xs font-semibold text-[#0F2942] dark:text-blue-400">
                Practice Only · Never affects GPA
                {activeQuiz.courseCode ? ` · ${activeQuiz.courseCode}` : ''}
                {activeQuiz.mode === 'timed'
                  ? ' · Timed'
                  : activeQuiz.mode === 'weak_topics'
                    ? ' · Weak Topics'
                    : ' · Quick'}
              </p>
              <h2 className="mt-1 text-lg font-bold text-slate-900 dark:text-slate-100">
                {activeQuiz.title}
              </h2>
              {activeQuiz.providerName && (
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  Generated by {activeQuiz.providerName}
                  {activeQuiz.model ? ` (${activeQuiz.model})` : ''}
                  {activeQuiz.usedFallback ? ' · backup provider' : ''}
                </p>
              )}
            </div>

            <div className="flex items-center gap-2">
              {activeQuiz.status === 'in_progress' && activeQuiz.timeLimitSeconds && (
                <span className="inline-flex items-center gap-1.5 rounded-xl bg-amber-50 px-3 py-2 font-mono text-sm font-semibold text-amber-800 tabular-nums dark:bg-amber-950/50 dark:text-amber-300">
                  <Clock className="h-4 w-4" aria-hidden="true" />
                  {formatCountdown(activeQuiz.timeLimitSeconds - elapsedSeconds)}
                </span>
              )}
              {activeQuiz.status === 'completed' && activeQuiz.score !== null && (
                <span className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-50 px-3.5 py-2 text-sm font-bold text-emerald-800 tabular-nums dark:bg-emerald-950/50 dark:text-emerald-300">
                  Practice score: {activeQuiz.score} / {activeQuiz.totalQuestions}
                </span>
              )}
              <button
                type="button"
                onClick={() => setActiveQuiz(null)}
                className="min-h-[40px] rounded-xl border border-slate-200 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                Close
              </button>
            </div>
          </div>

          {activeQuiz.status === 'in_progress' ? (
            <div className="space-y-5">
              {activeQuiz.questions.map((q, qIdx) => (
                <fieldset
                  key={q.index}
                  className="rounded-xl border border-slate-200 p-4 dark:border-slate-800"
                >
                  <legend className="px-1 text-xs font-semibold text-slate-500 dark:text-slate-400">
                    Question {qIdx + 1} of {activeQuiz.questions.length} · {q.topic}
                  </legend>
                  <p className="mt-1 text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {q.question}
                  </p>
                  <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {q.options.map((opt, optIdx) => {
                      const chosen = answers[qIdx] === optIdx;
                      return (
                        <button
                          key={optIdx}
                          type="button"
                          onClick={() =>
                            setAnswers((prev) => {
                              const next = [...prev];
                              next[qIdx] = optIdx;
                              return next;
                            })
                          }
                          className={`min-h-[44px] rounded-xl border px-3.5 py-2.5 text-left text-sm transition-colors ${
                            chosen
                              ? 'border-[#0F2942] bg-[#0F2942] font-medium text-white dark:border-blue-500 dark:bg-blue-500 dark:text-slate-950'
                              : 'border-slate-200 bg-slate-50 text-slate-800 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800'
                          }`}
                        >
                          <span className="mr-2 font-mono text-xs opacity-75">
                            {String.fromCharCode(65 + optIdx)}.
                          </span>
                          {opt}
                        </button>
                      );
                    })}
                  </div>
                </fieldset>
              ))}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                <span className="text-xs text-slate-500 tabular-nums dark:text-slate-400">
                  {answers.filter((a) => a !== null).length} of {activeQuiz.questions.length} answered
                </span>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleSubmitQuiz(false)}
                  className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#0F2942] px-6 text-sm font-semibold text-white hover:bg-[#163a5c] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950"
                >
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  {submitting ? 'Grading...' : 'Submit practice quiz'}
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {activeQuiz.weakTopics.length > 0 && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200">
                  <p className="font-semibold">Topics to review (added to your Study Planner)</p>
                  <p className="mt-1 text-xs">{activeQuiz.weakTopics.join(' · ')}</p>
                  {onOpenPlanner && (
                    <button
                      type="button"
                      onClick={onOpenPlanner}
                      className="mt-2 inline-flex items-center gap-1 text-xs font-semibold underline hover:no-underline"
                    >
                      <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
                      Open Study Planner
                    </button>
                  )}
                </div>
              )}

              {activeQuiz.answers.map((ans) => (
                <article
                  key={ans.questionIndex}
                  className={`rounded-xl border p-4 ${
                    ans.isCorrect
                      ? 'border-emerald-200 bg-emerald-50/40 dark:border-emerald-900/50 dark:bg-emerald-950/20'
                      : 'border-rose-200 bg-rose-50/40 dark:border-rose-900/50 dark:bg-rose-950/20'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {ans.questionIndex + 1}. {ans.question}
                    </p>
                    <span
                      className={`inline-flex shrink-0 items-center gap-1 text-xs font-semibold ${
                        ans.isCorrect
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-rose-700 dark:text-rose-400'
                      }`}
                    >
                      {ans.isCorrect ? (
                        <>
                          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                          Correct
                        </>
                      ) : (
                        <>
                          <XCircle className="h-4 w-4" aria-hidden="true" />
                          Review
                        </>
                      )}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                    Topic: {ans.topic}
                    {ans.courseCode ? ` · ${ans.courseCode}` : ''}
                  </p>
                  <p className="mt-2 text-xs text-slate-700 dark:text-slate-300">
                    Your answer:{' '}
                    <span className="font-semibold">
                      {ans.selectedOption !== null
                        ? `${String.fromCharCode(65 + ans.selectedOption)}. ${ans.options[ans.selectedOption] ?? ''}`
                        : 'Skipped'}
                    </span>
                  </p>
                  {!ans.isCorrect && (
                    <p className="mt-1 text-xs text-emerald-800 dark:text-emerald-300">
                      Correct answer:{' '}
                      <span className="font-semibold">
                        {String.fromCharCode(65 + ans.correctOption)}. {ans.options[ans.correctOption] ?? ''}
                      </span>
                    </p>
                  )}
                  <p className="mt-2 rounded-lg bg-white/80 p-2.5 text-xs leading-relaxed text-slate-700 dark:bg-slate-900/70 dark:text-slate-300">
                    <span className="font-semibold">Explanation:</span> {ans.explanation}
                  </p>
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Generator & Weak Topics Grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 lg:col-span-2 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Start a Practice Quiz
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Uploaded study notes are treated strictly as study material data.
              </p>
            </div>
            <div>
              <input
                ref={noteInputRef}
                type="file"
                accept="application/pdf,.pdf"
                onChange={(e) => void handleUploadNote(e)}
                className="hidden"
              />
              <button
                type="button"
                disabled={uploadingNote}
                onClick={() => noteInputRef.current?.click()}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <FileUp className="h-3.5 w-3.5" aria-hidden="true" />
                {uploadingNote ? 'Uploading...' : 'Upload note PDF'}
              </button>
            </div>
          </div>

          {aiBlockedReason && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-200">
              {aiBlockedReason}{' '}
              {!noticeAcknowledged && onOpenTutor && (
                <button
                  type="button"
                  onClick={onOpenTutor}
                  className="font-semibold underline hover:no-underline"
                >
                  Open AI Tutor
                </button>
              )}
            </div>
          )}

          {/* Mode selector */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {([
              { id: 'quick', label: 'Quick Quiz', desc: '5 questions, untimed', Icon: Sparkles },
              { id: 'timed', label: 'Timed Quiz', desc: '8 questions, 8 min', Icon: Clock },
              { id: 'weak_topics', label: 'Weak Topics', desc: '5 Qs on past mistakes', Icon: Target },
            ] as const).map(({ id, label, desc, Icon }) => {
              const active = mode === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setMode(id)}
                  className={`flex min-h-[64px] flex-col items-start justify-center rounded-xl border p-3 text-left transition-colors ${
                    active
                      ? 'border-[#0F2942] bg-[#0F2942] text-white dark:border-blue-500 dark:bg-blue-500 dark:text-slate-950'
                      : 'border-slate-200 bg-slate-50 text-slate-800 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
                    <Icon className="h-4 w-4" aria-hidden="true" />
                    {label}
                  </span>
                  <span className={`mt-0.5 text-xs ${active ? 'opacity-85' : 'text-slate-500 dark:text-slate-400'}`}>
                    {desc}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="quiz-course-code"
                className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Course code (optional, helps link weak topics to Planner)
              </label>
              <input
                id="quiz-course-code"
                type="text"
                value={courseCode}
                onChange={(e) => setCourseCode(e.target.value)}
                placeholder="e.g. MTH202"
                maxLength={32}
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
          </div>

          {/* Study notes checklist */}
          <div>
            <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              Choose study note PDFs ({selectedNoteIds.length}/5 selected)
            </p>
            {notes.length === 0 ? (
              <p className="mt-2 rounded-xl border border-dashed border-slate-300 p-4 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
                No study notes uploaded yet. Upload a text-based PDF above to generate questions from your own notes.
              </p>
            ) : (
              <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {notes.map((n) => {
                  const selected = selectedNoteIds.includes(n.id);
                  return (
                    <button
                      key={n.id}
                      type="button"
                      onClick={() => toggleNoteSelection(n.id)}
                      className={`flex min-h-[48px] items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-colors ${
                        selected
                          ? 'border-[#0F2942] bg-[#0F2942]/5 text-slate-900 dark:border-blue-400 dark:bg-blue-500/10 dark:text-slate-100'
                          : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300'
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <BookOpen className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                        <span className="truncate font-medium">{n.title}</span>
                      </span>
                      <span className="shrink-0 text-[11px] text-slate-500">
                        {n.pageCount}p {selected ? '✓' : ''}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              disabled={generating || Boolean(aiBlockedReason)}
              onClick={() => void handleGenerateQuiz()}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#0F2942] px-5 text-sm font-semibold text-white hover:bg-[#163a5c] disabled:opacity-50 dark:bg-blue-500 dark:text-slate-950"
            >
              <Play className="h-4 w-4" aria-hidden="true" />
              {generating ? 'Creating quiz...' : 'Generate practice quiz'}
            </button>
          </div>
        </section>

        {/* Weak Topics Card */}
        <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Weak Topics ({weakTopics.length})
            </h2>
            <Target className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          </div>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Topics you missed are automatically sent to your Study Planner.
          </p>

          {weakTopics.length === 0 ? (
            <p className="mt-4 rounded-xl bg-slate-50 p-4 text-xs text-slate-500 dark:bg-slate-800/50 dark:text-slate-400">
              No weak topics right now. Missed quiz questions will show up here for quick revision.
            </p>
          ) : (
            <ul className="mt-4 space-y-2.5">
              {weakTopics.map((wt) => (
                <li
                  key={wt.id}
                  className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs dark:border-slate-800 dark:bg-slate-950/50"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 dark:text-slate-100">
                        {wt.courseCode && (
                          <span className="mr-1.5 font-mono text-[#0F2942] dark:text-blue-400">
                            {wt.courseCode}
                          </span>
                        )}
                        {wt.topic}
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        Missed {wt.missCount}× · {wt.attemptCount} {wt.attemptCount === 1 ? 'try' : 'tries'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleResolveWeakTopic(wt.id)}
                      className="shrink-0 text-[11px] font-semibold text-emerald-700 hover:underline dark:text-emerald-400"
                    >
                      Got it
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Saved Attempts History */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-slate-500" aria-hidden="true" />
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Saved Practice Attempts ({quizzes.length})
          </h2>
        </div>

        {quizzes.length === 0 ? (
          <div className="mt-4 flex flex-col items-center justify-center rounded-xl bg-slate-50 p-8 text-center text-sm text-slate-500 dark:bg-slate-800/40 dark:text-slate-400">
            <HelpCircle className="h-6 w-6 opacity-50" aria-hidden="true" />
            <p className="mt-2">No quizzes yet. Generate your first quiz from your study notes above.</p>
          </div>
        ) : (
          <ul className="mt-4 divide-y divide-slate-100 dark:divide-slate-800">
            {quizzes.map((q) => (
              <li
                key={q.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {q.title}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    {q.mode === 'timed' ? 'Timed' : q.mode === 'weak_topics' ? 'Weak topics' : 'Quick'} ·{' '}
                    {q.courseCode ? `${q.courseCode} · ` : ''}
                    {formatTimestamp(q.startedAt)}
                    {q.status === 'completed' && q.score !== null
                      ? ` · Score ${q.score}/${q.totalQuestions}`
                      : ' · In progress'}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleOpenQuiz(q.id)}
                    className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-slate-200 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    {q.status === 'completed' ? 'Review' : 'Resume'}
                    <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  {confirmDeleteId === q.id ? (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handleDeleteQuiz(q.id)}
                        className="min-h-[38px] rounded-xl bg-rose-600 px-2.5 text-xs font-semibold text-white"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="min-h-[38px] rounded-xl border border-slate-200 px-2.5 text-xs text-slate-600 dark:border-slate-700 dark:text-slate-400"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(q.id)}
                      aria-label="Delete quiz"
                      className="flex h-9 w-9 items-center justify-center rounded-xl border border-rose-200 text-rose-600 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-400 dark:hover:bg-rose-950/40"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
