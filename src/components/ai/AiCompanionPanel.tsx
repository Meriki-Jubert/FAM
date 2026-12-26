import {
  BookOpen,
  FileUp,
  ImagePlus,
  Lock,
  MessageSquarePlus,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import { formatFileSize, formatTimestamp } from '../../lib/format';
import type {
  AiAvailabilitySummary,
  AiConversationDTO,
  AiMessageDTO,
  AiUsageStatus,
  ParentAliasLegendItem,
  StudyNoteDTO,
  TutorMode,
  User,
} from '../../types';

interface AiCompanionPanelProps {
  currentUser: User;
}

const TUTOR_MODES: Array<{ id: TutorMode; label: string; hint: string }> = [
  { id: 'teach', label: 'Teach me', hint: 'Clear explanations & examples' },
  { id: 'guide', label: 'Guide me', hint: 'Step-by-step hints & questions' },
  { id: 'show', label: 'Show me', hint: 'Full worked walkthrough' },
];

export function AiCompanionPanel({ currentUser }: AiCompanionPanelProps) {
  const isStudent = currentUser.role === 'student';
  const [availability, setAvailability] = useState<AiAvailabilitySummary | null>(null);
  const [usage, setUsage] = useState<AiUsageStatus | null>(null);
  const [noticeAcknowledged, setNoticeAcknowledged] = useState(true);
  const [childLegend, setChildLegend] = useState<ParentAliasLegendItem[]>([]);

  const [conversations, setConversations] = useState<AiConversationDTO[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AiMessageDTO[]>([]);
  const [notes, setNotes] = useState<StudyNoteDTO[]>([]);
  const [selectedNoteIds, setSelectedNoteIds] = useState<string[]>([]);

  const [tutorMode, setTutorMode] = useState<TutorMode>('teach');
  const [draft, setDraft] = useState('');
  const [homeworkImage, setHomeworkImage] = useState<File | null>(null);

  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [uploadingNote, setUploadingNote] = useState(false);
  const [acknowledging, setAcknowledging] = useState(false);
  const [confirmDeleteConvId, setConfirmDeleteConvId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const imageInputRef = useRef<HTMLInputElement>(null);
  const noteInputRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  const loadBootstrap = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [statusRes, convRes, notesRes] = await Promise.all([
        apiRequest<{
          availability: AiAvailabilitySummary;
          usage: AiUsageStatus;
          noticeAcknowledged: boolean;
          childLegend: ParentAliasLegendItem[];
        }>('/api/ai/status'),
        apiRequest<{ conversations: AiConversationDTO[] }>('/api/ai/conversations'),
        isStudent
          ? apiRequest<{ notes: StudyNoteDTO[] }>('/api/ai/notes')
          : Promise.resolve({ notes: [] as StudyNoteDTO[] }),
      ]);
      setAvailability(statusRes.availability);
      setUsage(statusRes.usage);
      setNoticeAcknowledged(statusRes.noticeAcknowledged);
      setChildLegend(statusRes.childLegend);
      setConversations(convRes.conversations);
      setNotes(notesRes.notes);
      setActiveConvId((prev) => {
        if (prev && convRes.conversations.some((c) => c.id === prev)) return prev;
        return convRes.conversations[0]?.id ?? null;
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load AI companion.');
    } finally {
      setLoading(false);
    }
  }, [isStudent]);

  const loadMessages = useCallback(async (conversationId: string) => {
    try {
      const res = await apiRequest<{ conversation: AiConversationDTO; messages: AiMessageDTO[] }>(
        `/api/ai/conversations/${conversationId}`,
      );
      setMessages(res.messages);
      if (res.conversation.tutorMode) {
        setTutorMode(res.conversation.tutorMode);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load messages.');
    }
  }, []);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  useEffect(() => {
    if (activeConvId) {
      void loadMessages(activeConvId);
    } else {
      setMessages([]);
    }
  }, [activeConvId, loadMessages]);

  useEffect(() => {
    const list = endRef.current?.closest('.overflow-y-auto');
    // Scroll only the chat list, so the page stays put
    if (list && list.scrollHeight > list.clientHeight) list.scrollTo({ top: list.scrollHeight, behavior: 'smooth' });
    else endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  const handleAcknowledgeNotice = async () => {
    setAcknowledging(true);
    setError(null);
    try {
      await apiRequest('/api/ai/acknowledge-notice', { method: 'POST' });
      setNoticeAcknowledged(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save acknowledgement.');
    } finally {
      setAcknowledging(false);
    }
  };

  const handleCreateChat = async () => {
    setError(null);
    try {
      const res = await apiRequest<{ conversation: AiConversationDTO }>('/api/ai/conversations', {
        method: 'POST',
        body: JSON.stringify({
          title: isStudent ? 'New study chat' : 'Family progress question',
          tutorMode: isStudent ? tutorMode : undefined,
        }),
      });
      setConversations((prev) => [res.conversation, ...prev]);
      setActiveConvId(res.conversation.id);
      setMessages([]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not start a new chat.');
    }
  };

  const handleDeleteChat = async (convId: string) => {
    setError(null);
    try {
      await apiRequest(`/api/ai/conversations/${convId}`, { method: 'DELETE' });
      setConfirmDeleteConvId(null);
      const remaining = conversations.filter((c) => c.id !== convId);
      setConversations(remaining);
      if (activeConvId === convId) {
        setActiveConvId(remaining[0]?.id ?? null);
      }
      setFeedback('Chat deleted.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete chat.');
    }
  };

  const handleUploadNote = async (file: File | null) => {
    if (!file) return;
    setUploadingNote(true);
    setError(null);
    setFeedback(null);
    try {
      const formData = new FormData();
      formData.append('pdf', file);
      formData.append('title', file.name.replace(/\.pdf$/i, ''));
      const res = await apiRequest<{ note: StudyNoteDTO }>('/api/ai/notes', {
        method: 'POST',
        body: formData,
      });
      setNotes((prev) => [res.note, ...prev]);
      setSelectedNoteIds((prev) => (prev.includes(res.note.id) ? prev : [...prev, res.note.id]));
      setFeedback(`Uploaded study note "${res.note.title}" (${res.note.pageCount} pages).`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not upload study note PDF.');
    } finally {
      setUploadingNote(false);
      if (noteInputRef.current) noteInputRef.current.value = '';
    }
  };

  const handleDeleteNote = async (noteId: string) => {
    setError(null);
    try {
      await apiRequest(`/api/ai/notes/${noteId}`, { method: 'DELETE' });
      setNotes((prev) => prev.filter((n) => n.id !== noteId));
      setSelectedNoteIds((prev) => prev.filter((id) => id !== noteId));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete study note.');
    }
  };

  const toggleNoteSelected = (noteId: string) => {
    setSelectedNoteIds((prev) =>
      prev.includes(noteId) ? prev.filter((id) => id !== noteId) : prev.length < 5 ? [...prev, noteId] : prev,
    );
  };

  const handleSend = async (event: FormEvent) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    if (!noticeAcknowledged) return;

    setSending(true);
    setError(null);
    setFeedback(null);
    try {
      let targetConvId = activeConvId;
      if (!targetConvId) {
        const created = await apiRequest<{ conversation: AiConversationDTO }>('/api/ai/conversations', {
          method: 'POST',
          body: JSON.stringify({
            title: text.slice(0, 60),
            tutorMode: isStudent ? tutorMode : undefined,
          }),
        });
        targetConvId = created.conversation.id;
        setConversations((prev) => [created.conversation, ...prev]);
        setActiveConvId(targetConvId);
      }

      let res: {
        userMessage: AiMessageDTO;
        assistantMessage: AiMessageDTO;
        usage: AiUsageStatus;
        childLegend?: ParentAliasLegendItem[];
      };

      if (homeworkImage) {
        const formData = new FormData();
        formData.append('message', text);
        formData.append('image', homeworkImage);
        if (isStudent) {
          formData.append('tutorMode', tutorMode);
          formData.append('noteIds', JSON.stringify(selectedNoteIds));
        }
        res = await apiRequest(`/api/ai/conversations/${targetConvId}/messages`, {
          method: 'POST',
          body: formData,
        });
      } else {
        res = await apiRequest(`/api/ai/conversations/${targetConvId}/messages`, {
          method: 'POST',
          body: JSON.stringify({
            message: text,
            tutorMode: isStudent ? tutorMode : undefined,
            noteIds: isStudent ? selectedNoteIds : undefined,
          }),
        });
      }

      setMessages((prev) => [...prev, res.userMessage, res.assistantMessage]);
      setUsage(res.usage);
      if (res.childLegend && res.childLegend.length > 0) {
        setChildLegend(res.childLegend);
      }
      setDraft('');
      setHomeworkImage(null);
      if (imageInputRef.current) imageInputRef.current.value = '';
      // Refresh conversation list titles
      const convRes = await apiRequest<{ conversations: AiConversationDTO[] }>('/api/ai/conversations');
      setConversations(convRes.conversations);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not get an AI response.');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {isStudent ? 'AI Study Tutor' : 'AI Parent Companion'}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {isStudent
              ? 'Private study chats with Teach me, Guide me, and Show me modes plus PDF study notes.'
              : 'Ask plain-language questions about your linked children. Names, matricules, and energy check-ins are never sent.'}
          </p>
        </div>
        {usage && (
          <div className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
            <Sparkles className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" aria-hidden="true" />
            <span>
              {usage.remainingMessages} of {usage.dailyLimit} messages left today
            </span>
          </div>
        )}
      </div>

      {/* First-use data notice */}
      {!loading && !noticeAcknowledged && (
        <div
          role="dialog"
          aria-modal="false"
          className="rounded-2xl border border-indigo-200 bg-indigo-50 p-5 dark:border-indigo-900/60 dark:bg-indigo-950/40"
        >
          <div className="flex items-start gap-3">
            <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-indigo-700 dark:text-indigo-300" aria-hidden="true" />
            <div className="space-y-2 text-sm text-indigo-950 dark:text-indigo-100">
              <p className="font-semibold">Before you start: how AI data sharing works</p>
              <p className="text-xs leading-relaxed text-indigo-900/90 dark:text-indigo-200/90">
                When you send a message here, your question (and any homework photo or attached study note text you choose)
                is sent to the active external AI provider configured by your family administrator.{' '}
                {isStudent
                  ? 'Your chats are private from parents and can be deleted anytime.'
                  : 'Your linked children are anonymized as "Child 1", "Child 2", etc. — real names, usernames, matricules, and student energy check-ins are never sent.'}
              </p>
              <p className="text-xs text-indigo-900/80 dark:text-indigo-200/80">
                AI answers are always clearly labeled and can occasionally make mistakes — double-check important school work.
              </p>
              <button
                type="button"
                disabled={acknowledging}
                onClick={() => void handleAcknowledgeNotice()}
                className="mt-1 inline-flex min-h-[42px] items-center rounded-xl bg-indigo-700 px-4 text-xs font-semibold text-white hover:bg-indigo-800 disabled:opacity-60 dark:bg-indigo-600"
              >
                {acknowledging ? 'Saving...' : 'I understand, start using AI'}
              </button>
            </div>
          </div>
        </div>
      )}

      {!loading && availability && !availability.available && (
        <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
          AI is currently turned off or no providers are configured. Ask your administrator to enable a provider in <strong>AI Providers</strong>.
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">
          {error}
        </div>
      )}
      {feedback && (
        <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
          {feedback}
        </div>
      )}

      {/* Parent anonymous legend (kept locally in UI, real names never sent to AI) */}
      {!isStudent && childLegend.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
          <Lock className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
          <span className="font-medium">Privacy key (local only, never sent to AI):</span>
          {childLegend.map((item) => (
            <span
              key={item.studentId}
              className="rounded-md bg-slate-100 px-2 py-0.5 font-medium text-slate-800 dark:bg-slate-800 dark:text-slate-200"
            >
              {item.label} = {item.displayName}
            </span>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[260px_1fr]">
        {/* Sidebar: private conversations + study notes */}
        <aside className="space-y-4">
          <section className="rounded-2xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
            <button
              type="button"
              onClick={() => void handleCreateChat()}
              className="mb-3 inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl bg-[#0F2942] px-3 text-sm font-semibold text-white hover:bg-[#163a5c] dark:bg-blue-600 dark:hover:bg-blue-500"
            >
              <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
              New chat
            </button>
            <div className="max-h-60 space-y-1 overflow-y-auto">
              {conversations.length === 0 ? (
                <p className="py-4 text-center text-xs text-slate-500">No chats yet.</p>
              ) : (
                conversations.map((conv) => (
                  <div
                    key={conv.id}
                    className={`group flex items-center justify-between gap-1 rounded-xl px-2.5 py-2 text-xs transition-colors ${
                      activeConvId === conv.id
                        ? 'bg-slate-100 font-semibold text-slate-900 dark:bg-slate-800 dark:text-slate-100'
                        : 'text-slate-600 hover:bg-slate-50 dark:text-slate-400 dark:hover:bg-slate-800/60'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setActiveConvId(conv.id)}
                      className="min-w-0 flex-1 truncate text-left"
                    >
                      {conv.title}
                    </button>
                    {confirmDeleteConvId === conv.id ? (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleDeleteChat(conv.id)}
                          className="rounded bg-red-700 px-1.5 py-0.5 text-[10px] font-semibold text-white"
                        >
                          Del
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteConvId(null)}
                          className="rounded px-1 py-0.5 text-[10px] text-slate-500"
                        >
                          No
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteConvId(conv.id)}
                        aria-label={`Delete chat ${conv.title}`}
                        className="rounded p-1 text-slate-400 hover:text-red-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
            {isStudent && (
              <p className="mt-2 flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
                Private from parents
              </p>
            )}
          </section>

          {isStudent && (
            <section className="rounded-2xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                  <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                  Study notes (PDF)
                </h2>
                <button
                  type="button"
                  disabled={uploadingNote}
                  onClick={() => noteInputRef.current?.click()}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
                >
                  <FileUp className="h-3 w-3" aria-hidden="true" />
                  {uploadingNote ? 'Reading...' : 'Upload'}
                </button>
                <input
                  ref={noteInputRef}
                  type="file"
                  accept="application/pdf,.pdf"
                  className="hidden"
                  onChange={(e) => void handleUploadNote(e.target.files?.[0] ?? null)}
                />
              </div>
              <p className="mb-2 text-[11px] text-slate-500 dark:text-slate-400">
                Select notes to attach to your next question. Treated strictly as study data.
              </p>
              <div className="max-h-48 space-y-1.5 overflow-y-auto">
                {notes.length === 0 ? (
                  <p className="py-3 text-center text-xs text-slate-500">No study notes uploaded.</p>
                ) : (
                  notes.map((note) => {
                    const checked = selectedNoteIds.includes(note.id);
                    return (
                      <div
                        key={note.id}
                        className={`flex items-start gap-2 rounded-lg border p-2 text-xs ${
                          checked
                            ? 'border-indigo-300 bg-indigo-50/70 dark:border-indigo-800 dark:bg-indigo-950/40'
                            : 'border-slate-200 dark:border-slate-800'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleNoteSelected(note.id)}
                          aria-label={`Attach ${note.title}`}
                          className="mt-0.5 h-3.5 w-3.5 rounded"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-medium text-slate-800 dark:text-slate-200">
                            {note.title}
                          </p>
                          <p className="text-[10px] text-slate-500">
                            {note.pageCount}p · {formatFileSize(note.fileSizeBytes)}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDeleteNote(note.id)}
                          aria-label={`Delete note ${note.title}`}
                          className="text-slate-400 hover:text-red-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </section>
          )}
        </aside>

        {/* Main Chat Area */}
        <section className="flex min-h-[540px] flex-col lg:h-[calc(100dvh-7rem)] lg:min-h-[420px] rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          {isStudent && (
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
              {TUTOR_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setTutorMode(m.id)}
                  className={`min-h-[38px] rounded-xl border px-3 text-xs font-semibold transition-colors ${
                    tutorMode === m.id
                      ? 'border-[#0F2942] bg-[#0F2942] text-white dark:border-blue-500 dark:bg-blue-600'
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300'
                  }`}
                  title={m.hint}
                >
                  {m.label}
                </button>
              ))}
              {selectedNoteIds.length > 0 && (
                <span className="ml-auto text-[11px] font-medium text-indigo-700 dark:text-indigo-300">
                  {selectedNoteIds.length} note{selectedNoteIds.length === 1 ? '' : 's'} attached
                </span>
              )}
            </div>
          )}

          {/* Messages */}
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4">
            {messages.length === 0 ? (
              <div className="flex h-full min-h-[260px] flex-col items-center justify-center text-center">
                <Sparkles className="mb-3 h-8 w-8 text-indigo-500" aria-hidden="true" />
                <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                  {isStudent
                    ? 'Ask a homework question or attach a study note'
                    : 'Ask how your linked children are doing'}
                </p>
                <p className="mt-1 max-w-sm text-xs text-slate-500 dark:text-slate-400">
                  {isStudent
                    ? 'Choose Teach me, Guide me, or Show me above. Upload a homework photo if a vision provider is enabled.'
                    : 'For example: "Which courses need the most attention this week?" or "What exams are coming up?"'}
                </p>
              </div>
            ) : (
              messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex ${msg.sender === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap ${
                      msg.sender === 'user'
                        ? 'bg-[#0F2942] text-white dark:bg-blue-600'
                        : 'border border-slate-200 bg-slate-50 text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100'
                    }`}
                  >
                    {msg.sender === 'assistant' && (
                      <div className="mb-1.5 flex flex-wrap items-center gap-1.5 border-b border-slate-200/80 pb-1 text-[11px] font-medium text-indigo-700 dark:border-slate-800 dark:text-indigo-300">
                        <Sparkles className="h-3 w-3" aria-hidden="true" />
                        <span>AI answer</span>
                        {msg.providerName && (
                          <span className="text-slate-500 dark:text-slate-400">
                            · {msg.providerName}
                            {msg.model ? ` (${msg.model})` : ''}
                            {msg.usedFallback ? ' · backup' : ''}
                          </span>
                        )}
                      </div>
                    )}
                    {msg.hasImage && (
                      <div className="mb-1.5 text-[11px] opacity-80">Attached homework photo</div>
                    )}
                    <div>{msg.content}</div>
                    <div
                      className={`mt-1.5 text-[10px] ${
                        msg.sender === 'user' ? 'text-white/70' : 'text-slate-400'
                      }`}
                    >
                      {formatTimestamp(msg.createdAt)}
                    </div>
                  </div>
                </div>
              ))
            )}
            <div ref={endRef} />
          </div>

          {/* Composer */}
          <form onSubmit={handleSend} className="border-t border-slate-200 p-3 dark:border-slate-800">
            {homeworkImage && (
              <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs text-sky-900 dark:border-sky-900/60 dark:bg-sky-950/40 dark:text-sky-200">
                <span className="truncate">Homework photo: {homeworkImage.name}</span>
                <button
                  type="button"
                  onClick={() => {
                    setHomeworkImage(null);
                    if (imageInputRef.current) imageInputRef.current.value = '';
                  }}
                  aria-label="Remove homework photo"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            )}
            <div className="flex items-end gap-2">
              {isStudent && (
                <>
                  <button
                    type="button"
                    disabled={!availability?.hasVision || !noticeAcknowledged || sending}
                    onClick={() => imageInputRef.current?.click()}
                    title={
                      availability?.hasVision
                        ? 'Attach homework photo (PNG, JPEG, WebP)'
                        : 'No vision provider enabled right now'
                    }
                    aria-label="Attach homework photo"
                    className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                  >
                    <ImagePlus className="h-5 w-5" aria-hidden="true" />
                  </button>
                  <input
                    ref={imageInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => setHomeworkImage(e.target.files?.[0] ?? null)}
                  />
                </>
              )}
              <textarea
                rows={2}
                disabled={!noticeAcknowledged || sending || !availability?.available}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSend(e as unknown as FormEvent);
                  }
                }}
                placeholder={
                  isStudent
                    ? 'Ask your tutor a question...'
                    : 'Ask about your linked children\'s progress...'
                }
                className="min-h-[44px] flex-1 resize-none rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#0F2942] focus:outline-none disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
              <button
                type="submit"
                disabled={!noticeAcknowledged || sending || !draft.trim() || !availability?.available}
                aria-label="Send message"
                className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#0F2942] px-4 text-sm font-semibold text-white hover:bg-[#163a5c] disabled:opacity-50 dark:bg-blue-600 dark:hover:bg-blue-500"
              >
                <Send className="h-4 w-4" aria-hidden="true" />
                <span className="hidden sm:inline">{sending ? 'Thinking...' : 'Send'}</span>
              </button>
            </div>
          </form>
        </section>
      </div>
    </div>
  );
}
