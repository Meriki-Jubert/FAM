import { AlertCircle, Link2, Trash2 } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import { formatTimestamp } from '../../lib/format';
import type { FamilyLink, User } from '../../types';

interface LinksPanelProps {
  onDataChanged: () => void;
}

export function LinksPanel({ onDataChanged }: LinksPanelProps) {
  const [links, setLinks] = useState<FamilyLink[]>([]);
  const [parents, setParents] = useState<User[]>([]);
  const [students, setStudents] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [parentId, setParentId] = useState('');
  const [studentId, setStudentId] = useState('');
  const [relationship, setRelationship] = useState('Parent');
  const [submitting, setSubmitting] = useState(false);

  const [unlinkTarget, setUnlinkTarget] = useState<FamilyLink | null>(null);
  const [unlinking, setUnlinking] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [linksRes, parentsRes, studentsRes] = await Promise.all([
        apiRequest<{ links: FamilyLink[] }>('/api/admin/links'),
        apiRequest<{ users: User[] }>('/api/admin/users?role=parent'),
        apiRequest<{ users: User[] }>('/api/admin/users?role=student'),
      ]);
      setLinks(linksRes.links);
      setParents(parentsRes.users);
      setStudents(studentsRes.users);
      setParentId((prev) => prev || parentsRes.users[0]?.id || '');
      setStudentId((prev) => prev || studentsRes.users[0]?.id || '');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load family links.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCreateLink = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setFeedback(null);
    if (!parentId || !studentId) {
      setError('Select both a parent and a student account.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiRequest<{ link: FamilyLink }>('/api/admin/links', {
        method: 'POST',
        body: JSON.stringify({ parentId, studentId, relationship }),
      });
      setFeedback(
        `Linked @${res.link.parentUsername} to @${res.link.studentUsername} (${res.link.relationship}).`,
      );
      await loadData();
      onDataChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create link.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRemoveLink = async () => {
    if (!unlinkTarget) return;
    setUnlinking(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/admin/links/${unlinkTarget.id}`, { method: 'DELETE' });
      setFeedback(
        `Removed link between @${unlinkTarget.parentUsername} and @${unlinkTarget.studentUsername}.`,
      );
      setUnlinkTarget(null);
      await loadData();
      onDataChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not remove link.');
      setUnlinkTarget(null);
    } finally {
      setUnlinking(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          Family Links
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Parents can only access students explicitly linked to them here.
        </p>
      </div>

      {feedback && (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-200"
        >
          {feedback}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreateLink(e)}
        className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
      >
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Link parent to student
        </h2>
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-4">
          <select
            aria-label="Select parent"
            value={parentId}
            onChange={(e) => setParentId(e.target.value)}
            disabled={parents.length === 0}
            className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          >
            {parents.length === 0 ? (
              <option value="">No parents yet</option>
            ) : (
              parents.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.displayName} (@{p.username})
                </option>
              ))
            )}
          </select>

          <select
            aria-label="Select student"
            value={studentId}
            onChange={(e) => setStudentId(e.target.value)}
            disabled={students.length === 0}
            className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          >
            {students.length === 0 ? (
              <option value="">No students yet</option>
            ) : (
              students.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.displayName} (@{s.username})
                </option>
              ))
            )}
          </select>

          <input
            type="text"
            aria-label="Relationship label"
            value={relationship}
            onChange={(e) => setRelationship(e.target.value)}
            placeholder="Relationship (e.g. Mother)"
            className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />

          <button
            type="submit"
            disabled={submitting || parents.length === 0 || students.length === 0}
            className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[#0F2942] px-4 text-sm font-medium text-white whitespace-nowrap transition-colors hover:bg-[#173a5d] disabled:cursor-not-allowed disabled:opacity-50 dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
          >
            <Link2 className="h-4 w-4" aria-hidden="true" />
            {submitting ? 'Linking...' : 'Create link'}
          </button>
        </div>
      </form>

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        {loading ? (
          <div className="space-y-3 p-5">
            {[1, 2].map((n) => (
              <div key={n} className="h-14 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
            ))}
          </div>
        ) : links.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            No parent–student links exist yet. Create parent and student accounts first, then link them above.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {links.map((link) => (
              <div
                key={link.id}
                className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:px-5"
              >
                <div>
                  <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                    {link.parentDisplayName}{' '}
                    <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                      (@{link.parentUsername})
                    </span>
                    <span className="mx-2 text-slate-400">→</span>
                    {link.studentDisplayName}{' '}
                    <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                      (@{link.studentUsername})
                    </span>
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500 tabular-nums dark:text-slate-400">
                    {link.relationship} · Linked {formatTimestamp(link.createdAt)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setUnlinkTarget(link)}
                  className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-red-200 bg-white px-3 text-xs font-medium text-red-700 whitespace-nowrap transition-colors hover:bg-red-50 dark:border-red-900/60 dark:bg-slate-950 dark:text-red-400 dark:hover:bg-red-950/40"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Remove link
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {unlinkTarget && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-4 backdrop-blur-xs sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-labelledby="remove-link-title"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <h2 id="remove-link-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              Remove family link?
            </h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              @{unlinkTarget.parentUsername} will immediately lose permission to view @{unlinkTarget.studentUsername}&apos;s account.
            </p>
            <div className="mt-6 flex gap-2">
              <button
                type="button"
                disabled={unlinking}
                onClick={() => void handleRemoveLink()}
                className="min-h-[44px] flex-1 rounded-xl bg-red-700 px-4 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-60 dark:bg-red-600 dark:hover:bg-red-500"
              >
                {unlinking ? 'Removing...' : 'Remove link'}
              </button>
              <button
                type="button"
                onClick={() => setUnlinkTarget(null)}
                className="min-h-[44px] rounded-xl border border-slate-300 px-4 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
