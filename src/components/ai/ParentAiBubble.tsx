import {
  Lock,
  MessageCircle,
  MessageSquarePlus,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import { formatTimestamp } from '../../lib/format';
import type {
  AiAvailabilitySummary,
  AiConversationDTO,
  AiMessageDTO,
  AiUsageStatus,
  ParentAliasLegendItem,
  User,
} from '../../types';

interface ParentAiBubbleProps {
  currentUser: User;
}

export function ParentAiBubble({ currentUser }: ParentAiBubbleProps) {
  const isParent = currentUser.role === 'parent';

  const [isOpen, setIsOpen] = useState(false);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);

  const [availability, setAvailability] = useState<AiAvailabilitySummary | null>(null);
  const [usage, setUsage] = useState<AiUsageStatus | null>(null);
  const [noticeAcknowledged, setNoticeAcknowledged] = useState(true);
  const [childLegend, setChildLegend] = useState<ParentAliasLegendItem[]>([]);

  const [conversations, setConversations] = useState<AiConversationDTO[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AiMessageDTO[]>([]);
  const [draft, setDraft] = useState('');

  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [acknowledging, setAcknowledging] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const loadBootstrap = useCallback(async () => {
    if (!isParent) return;
    setLoading(true);
    setError(null);
    try {
      const [statusRes, convRes] = await Promise.all([
        apiRequest<{
          availability: AiAvailabilitySummary;
          usage: AiUsageStatus;
          noticeAcknowledged: boolean;
          childLegend: ParentAliasLegendItem[];
        }>('/api/ai/status'),
        apiRequest<{ conversations: AiConversationDTO[] }>('/api/ai/conversations'),
      ]);
      setAvailability(statusRes.availability);
      setUsage(statusRes.usage);
      setNoticeAcknowledged(statusRes.noticeAcknowledged);
      setChildLegend(statusRes.childLegend);
      setConversations(convRes.conversations);
      setActiveConvId((prev) => {
        if (prev && convRes.conversations.some((c) => c.id === prev)) return prev;
        return convRes.conversations[0]?.id ?? null;
      });
      setHasLoadedOnce(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load AI helper.');
    } finally {
      setLoading(false);
    }
  }, [isParent]);

  const loadMessages = useCallback(
    async (conversationId: string) => {
      if (!isParent) return;
      try {
        const res = await apiRequest<{ conversation: AiConversationDTO; messages: AiMessageDTO[] }>(
          `/api/ai/conversations/${conversationId}`,
        );
        setMessages(res.messages);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Could not load conversation history.');
      }
    },
    [isParent],
  );

  // Lazy-load on first open; once loaded, state persists across every tab switch.
  useEffect(() => {
    if (isOpen && !hasLoadedOnce) {
      void loadBootstrap();
    }
  }, [isOpen, hasLoadedOnce, loadBootstrap]);

  useEffect(() => {
    if (!hasLoadedOnce) return;
    if (activeConvId) {
      void loadMessages(activeConvId);
    } else {
      setMessages([]);
    }
  }, [activeConvId, hasLoadedOnce, loadMessages]);

  useEffect(() => {
    if (isOpen) {
      const list = endRef.current?.closest('.overflow-y-auto');
    // Scroll only the chat list, so the page stays put
    if (list && list.scrollHeight > list.clientHeight) list.scrollTo({ top: list.scrollHeight, behavior: 'smooth' });
    else endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [messages, isOpen]);

  useEffect(() => {
    if (isOpen && noticeAcknowledged) {
      inputRef.current?.focus();
    }
  }, [isOpen, noticeAcknowledged]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen]);

  if (!isParent) return null;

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

  const handleNewConversation = async () => {
    setError(null);
    setConfirmDelete(false);
    try {
      const res = await apiRequest<{ conversation: AiConversationDTO }>('/api/ai/conversations', {
        method: 'POST',
        body: JSON.stringify({ title: 'Family progress question' }),
      });
      setConversations((prev) => [res.conversation, ...prev]);
      setActiveConvId(res.conversation.id);
      setMessages([]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not start a new chat.');
    }
  };

  const handleDeleteActiveConversation = async () => {
    if (!activeConvId) return;
    setError(null);
    try {
      await apiRequest(`/api/ai/conversations/${activeConvId}`, { method: 'DELETE' });
      setConversations((prev) => {
        const next = prev.filter((c) => c.id !== activeConvId);
        setActiveConvId(next[0]?.id ?? null);
        return next;
      });
      setConfirmDelete(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete chat.');
    }
  };

  const handleSend = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || sending || !noticeAcknowledged) return;

    setSending(true);
    setError(null);
    try {
      let convId = activeConvId;
      if (!convId) {
        const created = await apiRequest<{ conversation: AiConversationDTO }>('/api/ai/conversations', {
          method: 'POST',
          body: JSON.stringify({ title: trimmed.slice(0, 60) }),
        });
        convId = created.conversation.id;
        setConversations((prev) => [created.conversation, ...prev]);
        setActiveConvId(convId);
      }

      const res = await apiRequest<{
        userMessage: AiMessageDTO;
        assistantMessage: AiMessageDTO;
        usage: AiUsageStatus;
        needsClarification?: boolean;
        childLegend?: ParentAliasLegendItem[];
      }>(`/api/ai/conversations/${convId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ message: trimmed }),
      });

      setMessages((prev) => [...prev, res.userMessage, res.assistantMessage]);
      setUsage(res.usage);
      if (res.childLegend) setChildLegend(res.childLegend);
      setDraft('');
      setConversations((prev) =>
        prev.map((c) =>
          c.id === convId
            ? {
                ...c,
                title: c.messageCount === 0 ? trimmed.slice(0, 60) : c.title,
                messageCount: c.messageCount + 2,
                updatedAt: new Date().toISOString(),
              }
            : c,
        ),
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to send message.');
    } finally {
      setSending(false);
    }
  };

  const dailyLimitReached = usage !== null && usage.remainingMessages <= 0;
  const aiUnavailable = availability !== null && !availability.available;

  return (
    <>
      {/* Floating Chat Panel — stays mounted when closed or switching tabs to keep history intact */}
      {isOpen && (
        <section
          role="dialog"
          aria-modal="false"
          aria-label="Parent AI Helper"
          className="fixed inset-x-2 top-16 bottom-[4.75rem] z-50 flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl lg:inset-x-auto lg:top-auto lg:right-6 lg:bottom-24 lg:h-[min(600px,calc(100dvh-8rem))] lg:w-[390px] dark:border-slate-700 dark:bg-slate-900"
        >
          {/* Header */}
          <header className="flex items-center justify-between gap-2 border-b border-slate-200 bg-[#0F2942] px-4 py-3 text-white dark:border-slate-800 dark:bg-slate-950">
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white/15">
                <Sparkles className="h-4 w-4" aria-hidden="true" />
              </div>
              <div className="min-w-0">
                <h2 className="truncate text-sm font-semibold leading-tight">Parent AI Helper</h2>
                {usage && (
                  <p className="text-[11px] text-white/75 tabular-nums">
                    {usage.remainingMessages}/{usage.dailyLimit} left today
                  </p>
                )}
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => void handleNewConversation()}
                title="New chat"
                aria-label="Start new chat"
                className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl text-white/85 transition-colors hover:bg-white/15 hover:text-white"
              >
                <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                title="Close chat"
                aria-label="Close Parent AI Helper"
                className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl text-white/90 transition-colors hover:bg-white/15 hover:text-white"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
          </header>

          {/* Conversation Picker + Delete */}
          {noticeAcknowledged && conversations.length > 0 && (
            <div className="flex items-center gap-2 border-b border-slate-100 bg-slate-50 px-3 py-2 dark:border-slate-800 dark:bg-slate-950/60">
              <select
                aria-label="Select conversation"
                value={activeConvId ?? ''}
                onChange={(e) => {
                  setActiveConvId(e.target.value || null);
                  setConfirmDelete(false);
                }}
                className="min-h-[36px] min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              >
                {conversations.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
              {!confirmDelete ? (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  disabled={!activeConvId}
                  aria-label="Delete selected chat"
                  className="inline-flex min-h-[36px] min-w-[36px] shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:bg-red-50 hover:text-red-700 disabled:opacity-40 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-red-950/40 dark:hover:text-red-400"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              ) : (
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleDeleteActiveConversation()}
                    className="min-h-[36px] rounded-lg bg-red-600 px-2.5 text-[11px] font-semibold text-white hover:bg-red-700"
                  >
                    Delete
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="min-h-[36px] rounded-lg border border-slate-200 px-2 text-[11px] font-medium text-slate-600 dark:border-slate-700 dark:text-slate-300"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Privacy Strip */}
          {noticeAcknowledged && (
            <div className="flex items-start gap-2 border-b border-slate-100 bg-emerald-50/60 px-3.5 py-2 text-[11px] text-emerald-900 dark:border-slate-800 dark:bg-emerald-950/30 dark:text-emerald-200">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <p>
                Names are swapped to{' '}
                {childLegend.length > 0
                  ? childLegend.map((c) => c.label).join(', ')
                  : 'Child 1, Child 2'}{' '}
                before sending to AI, then swapped back to first names here.
              </p>
            </div>
          )}

          {/* Body */}
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-3">
            {loading && !hasLoadedOnce ? (
              <div className="space-y-2 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                Loading your chats...
              </div>
            ) : !noticeAcknowledged ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3 dark:border-slate-700 dark:bg-slate-800/60">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                  <Lock className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  Privacy Notice
                </div>
                <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                  Questions are answered using your family&apos;s linked progress summaries only. Before anything is sent to an AI provider, real names, usernames, and student IDs are automatically swapped to anonymous labels like <strong>Child 1</strong> and <strong>Child 2</strong>, then swapped back to first names in the reply.
                </p>
                <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                  Private energy check-ins and student tutor chats are never shared.
                </p>
                <button
                  type="button"
                  disabled={acknowledging}
                  onClick={() => void handleAcknowledgeNotice()}
                  className="inline-flex min-h-[42px] w-full items-center justify-center rounded-xl bg-[#0F2942] px-4 text-xs font-semibold text-white hover:bg-[#173a5d] disabled:opacity-50 dark:bg-blue-500 dark:text-slate-950"
                >
                  {acknowledging ? 'Saving...' : 'I understand, continue'}
                </button>
              </div>
            ) : (
              <>
                {aiUnavailable && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                    No AI providers are enabled right now. Ask an administrator to turn one on.
                  </div>
                )}

                {messages.length === 0 ? (
                  <div className="py-8 text-center space-y-2">
                    <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-2xl bg-slate-100 text-[#0F2942] dark:bg-slate-800 dark:text-blue-400">
                      <MessageCircle className="h-5 w-5" aria-hidden="true" />
                    </div>
                    <p className="text-sm font-medium text-slate-800 dark:text-slate-100">
                      Ask about your linked children
                    </p>
                    <p className="mx-auto max-w-[260px] text-xs text-slate-500 dark:text-slate-400">
                      Try asking about weekly study hours, weak courses, streaks, upcoming exams, or how plans are going.
                    </p>
                  </div>
                ) : (
                  messages.map((m) => (
                    <div
                      key={m.id}
                      className={`flex flex-col ${m.sender === 'user' ? 'items-end' : 'items-start'}`}
                    >
                      <div
                        className={`max-w-[88%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed ${
                          m.sender === 'user'
                            ? 'bg-[#0F2942] text-white dark:bg-blue-500 dark:text-slate-950'
                            : 'border border-slate-200 bg-slate-50 text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100'
                        }`}
                      >
                        {m.content}
                      </div>
                      <span className="mt-1 px-1 text-[10px] text-slate-400">
                        {formatTimestamp(m.createdAt)}
                        {m.sender === 'assistant' && m.isAiGenerated && m.providerName
                          ? ` · ${m.providerName}${m.usedFallback ? ' (backup)' : ''}`
                          : m.sender === 'assistant' && !m.isAiGenerated
                            ? ' · Clarification'
                            : ''}
                      </span>
                    </div>
                  ))
                )}

                {sending && (
                  <div className="flex items-start">
                    <div className="rounded-2xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400">
                      Thinking...
                    </div>
                  </div>
                )}

                {error && (
                  <div
                    role="alert"
                    className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200"
                  >
                    {error}
                  </div>
                )}
                <div ref={endRef} />
              </>
            )}
          </div>

          {/* Input Bar */}
          {noticeAcknowledged && (
            <form
              onSubmit={(e) => void handleSend(e)}
              className="border-t border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900"
            >
              <div className="flex items-end gap-2">
                <textarea
                  ref={inputRef}
                  rows={2}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleSend(e);
                    }
                  }}
                  placeholder={
                    dailyLimitReached
                      ? 'Daily AI message limit reached.'
                      : 'Ask a question about progress...'
                  }
                  disabled={sending || dailyLimitReached || aiUnavailable}
                  maxLength={4000}
                  className="max-h-28 min-h-[44px] flex-1 resize-none rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#0F2942] focus:outline-none disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
                <button
                  type="submit"
                  disabled={sending || !draft.trim() || dailyLimitReached || aiUnavailable}
                  aria-label="Send message"
                  className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl bg-[#0F2942] text-white transition-colors hover:bg-[#173a5d] disabled:opacity-40 dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
                >
                  <Send className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </form>
          )}
        </section>
      )}

      {/* Floating Toggle Button — sits above the h-16 mobile bottom nav */}
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        aria-label={isOpen ? 'Close Parent AI Helper' : 'Open Parent AI Helper'}
        className="fixed right-4 bottom-[5.25rem] z-40 inline-flex h-13 w-13 items-center justify-center rounded-full bg-[#0F2942] text-white shadow-lg transition-transform hover:scale-105 hover:bg-[#173a5d] active:scale-95 lg:right-6 lg:bottom-6 dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
      >
        {isOpen ? (
          <X className="h-5 w-5" aria-hidden="true" />
        ) : (
          <Sparkles className="h-5 w-5" aria-hidden="true" />
        )}
      </button>
    </>
  );
}
