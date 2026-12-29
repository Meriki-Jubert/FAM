import { MessageSquare, Reply, Send } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import { formatTimestamp } from '../../lib/format';
import type { ResultCommentDTO, User } from '../../types';

interface ResultCommentsSectionProps {
  resultId: string;
  currentUser: User;
  isDeleted: boolean;
  isPastYearView?: boolean;
}

export function ResultCommentsSection({
  resultId,
  currentUser,
  isDeleted,
  isPastYearView = false,
}: ResultCommentsSectionProps) {
  const [comments, setComments] = useState<ResultCommentDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [newBody, setNewBody] = useState('');
  const [postingNew, setPostingNew] = useState(false);

  const [replyToId, setReplyToId] = useState<string | null>(null);
  const [replyBody, setReplyBody] = useState('');
  const [postingReply, setPostingReply] = useState(false);
  const [postError, setPostError] = useState<string | null>(null);

  const canPostTopLevel = currentUser.role === 'parent' && !isDeleted && !isPastYearView;
  const canReply = (currentUser.role === 'parent' || currentUser.role === 'student') && !isDeleted && !isPastYearView;

  const loadComments = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<{ comments: ResultCommentDTO[] }>(
        `/api/results/${resultId}/comments`,
      );
      setComments(data.comments);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load comments.');
    } finally {
      setLoading(false);
    }
  }, [resultId]);

  useEffect(() => {
    void loadComments();
  }, [loadComments]);

  const threads = useMemo(() => {
    const byId = new Map(comments.map((c) => [c.id, c]));
    const roots: ResultCommentDTO[] = [];
    const repliesByRoot = new Map<string, ResultCommentDTO[]>();

    for (const c of comments) {
      if (!c.parentCommentId || !byId.has(c.parentCommentId)) {
        roots.push(c);
      } else {
        // Group nested replies under their top-level parent thread
        let cursor: ResultCommentDTO = c;
        const visited = new Set<string>([c.id]);
        while (cursor.parentCommentId && byId.has(cursor.parentCommentId)) {
          const next = byId.get(cursor.parentCommentId)!;
          if (visited.has(next.id)) break;
          visited.add(next.id);
          cursor = next;
        }
        const list = repliesByRoot.get(cursor.id) ?? [];
        list.push(c);
        repliesByRoot.set(cursor.id, list);
      }
    }

    return roots.map((root) => ({
      root,
      replies: repliesByRoot.get(root.id) ?? [],
    }));
  }, [comments]);

  const handlePostTopLevel = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = newBody.trim();
    if (!trimmed) return;
    setPostingNew(true);
    setPostError(null);
    try {
      const res = await apiRequest<{ comment: ResultCommentDTO }>(
        `/api/results/${resultId}/comments`,
        {
          method: 'POST',
          body: JSON.stringify({ body: trimmed }),
        },
      );
      setComments((prev) => [...prev, res.comment]);
      setNewBody('');
    } catch (err) {
      setPostError(err instanceof ApiError ? err.message : 'Unable to post comment.');
    } finally {
      setPostingNew(false);
    }
  };

  const handlePostReply = async (event: FormEvent, parentCommentId: string) => {
    event.preventDefault();
    const trimmed = replyBody.trim();
    if (!trimmed) return;
    setPostingReply(true);
    setPostError(null);
    try {
      const res = await apiRequest<{ comment: ResultCommentDTO }>(
        `/api/results/${resultId}/comments`,
        {
          method: 'POST',
          body: JSON.stringify({ body: trimmed, parentCommentId }),
        },
      );
      setComments((prev) => [...prev, res.comment]);
      setReplyBody('');
      setReplyToId(null);
    } catch (err) {
      setPostError(err instanceof ApiError ? err.message : 'Unable to post reply.');
    } finally {
      setPostingReply(false);
    }
  };

  return (
    <section
      aria-labelledby="result-comments-heading"
      className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-4 dark:border-slate-800">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
          <h2
            id="result-comments-heading"
            className="text-sm font-semibold text-slate-900 dark:text-slate-100"
          >
            Parent Comments &amp; Replies ({comments.length})
          </h2>
        </div>
        <span className="text-xs text-slate-500 dark:text-slate-400">
          {isPastYearView
            ? 'Read-only (past year)'
            : currentUser.role === 'parent'
              ? isDeleted
                ? 'Read-only (deleted result)'
                : 'Audit logged'
              : currentUser.role === 'student'
                ? isDeleted
                  ? 'Read-only'
                  : 'Reply to parent comments'
                : 'Read-only'}
        </span>
      </div>

      {postError && (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200"
        >
          {postError}
        </div>
      )}

      {canPostTopLevel && (
        <form onSubmit={(e) => void handlePostTopLevel(e)} className="mt-4 space-y-2.5">
          <label
            htmlFor="new-parent-comment"
            className="block text-xs font-medium text-slate-700 dark:text-slate-300"
          >
            Leave a comment for this result
          </label>
          <textarea
            id="new-parent-comment"
            rows={3}
            maxLength={2000}
            value={newBody}
            onChange={(e) => setNewBody(e.target.value)}
            placeholder="Write feedback, praise, or a question about these grades..."
            className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0F2942] focus:outline-none focus:ring-2 focus:ring-[#0F2942]/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-400 dark:focus:ring-blue-400/20"
          />
          <div className="flex items-center justify-between gap-3">
            <span className="font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
              {newBody.length}/2000
            </span>
            <button
              type="submit"
              disabled={postingNew || newBody.trim().length === 0}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-[#0F2942] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#173a5d] disabled:opacity-50 dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
              {postingNew ? 'Posting...' : 'Post comment'}
            </button>
          </div>
        </form>
      )}

      <div className="mt-5">
        {loading ? (
          <p className="py-4 text-sm text-slate-500 dark:text-slate-400">Loading comments...</p>
        ) : error ? (
          <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200">
            <p>{error}</p>
            <button
              type="button"
              onClick={() => void loadComments()}
              className="mt-1 text-xs font-semibold underline"
            >
              Retry
            </button>
          </div>
        ) : threads.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">
            {currentUser.role === 'parent'
              ? 'No comments yet. Share feedback or ask a question above.'
              : 'No parent comments on this result yet.'}
          </div>
        ) : (
          <div className="space-y-4">
            {threads.map(({ root, replies }) => (
              <article
                key={root.id}
                className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 dark:border-slate-800 dark:bg-slate-950/50"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {root.authorDisplayName}
                    </span>
                    <span className="text-xs font-medium text-slate-500 capitalize dark:text-slate-400">
                      {root.authorRole}
                    </span>
                  </div>
                  <time className="font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                    {formatTimestamp(root.createdAt)}
                  </time>
                </div>
                <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-slate-700 dark:text-slate-300">
                  {root.body}
                </p>

                {replies.length > 0 && (
                  <div className="mt-3 space-y-2.5 border-l-2 border-slate-200 pl-4 dark:border-slate-700">
                    {replies.map((reply) => (
                      <div
                        key={reply.id}
                        className="rounded-xl border border-slate-200/80 bg-white p-3 dark:border-slate-800 dark:bg-slate-900"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                              {reply.authorDisplayName}
                            </span>
                            <span className="text-[11px] font-medium text-slate-500 capitalize dark:text-slate-400">
                              {reply.authorRole}
                            </span>
                          </div>
                          <time className="font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                            {formatTimestamp(reply.createdAt)}
                          </time>
                        </div>
                        <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed text-slate-700 dark:text-slate-300">
                          {reply.body}
                        </p>
                      </div>
                    ))}
                  </div>
                )}

                {canReply && (
                  <div className="mt-3">
                    {replyToId === root.id ? (
                      <form
                        onSubmit={(e) => void handlePostReply(e, root.id)}
                        className="space-y-2 pt-1"
                      >
                        <label
                          htmlFor={`reply-${root.id}`}
                          className="sr-only"
                        >
                          Reply to {root.authorDisplayName}
                        </label>
                        <textarea
                          id={`reply-${root.id}`}
                          rows={2}
                          maxLength={2000}
                          autoFocus
                          value={replyBody}
                          onChange={(e) => setReplyBody(e.target.value)}
                          placeholder={`Reply to ${root.authorDisplayName}...`}
                          className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0F2942] focus:outline-none focus:ring-2 focus:ring-[#0F2942]/20 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-400"
                        />
                        <div className="flex items-center gap-2">
                          <button
                            type="submit"
                            disabled={postingReply || replyBody.trim().length === 0}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[#0F2942] px-3 text-xs font-semibold text-white hover:bg-[#173a5d] disabled:opacity-50 dark:bg-blue-500 dark:text-slate-950"
                          >
                            <Send className="h-3 w-3" aria-hidden="true" />
                            {postingReply ? 'Sending...' : 'Send reply'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setReplyToId(null);
                              setReplyBody('');
                              setPostError(null);
                            }}
                            className="inline-flex min-h-[36px] items-center rounded-lg border border-slate-300 px-3 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                          >
                            Cancel
                          </button>
                        </div>
                      </form>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setReplyToId(root.id);
                          setReplyBody('');
                          setPostError(null);
                        }}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-[#0F2942] hover:bg-slate-200/70 dark:text-blue-400 dark:hover:bg-slate-800"
                      >
                        <Reply className="h-3.5 w-3.5" aria-hidden="true" />
                        Reply
                      </button>
                    )}
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
