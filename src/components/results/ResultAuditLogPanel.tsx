import { AlertCircle, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import {
  formatAuditAction,
  formatGradeSnapshot,
  formatTimestamp,
  RESULT_AUDIT_ACTION_OPTIONS,
} from '../../lib/format';
import type { AuditLogItem, AuditLogResponse, StudentSummary, User } from '../../types';

interface ResultAuditLogPanelProps {
  currentUser: User;
}

const PAGE_SIZE = 20;

export function ResultAuditLogPanel({ currentUser }: ResultAuditLogPanelProps) {
  const [items, setItems] = useState<AuditLogItem[]>([]);
  const [students, setStudents] = useState<StudentSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [studentId, setStudentId] = useState('all');
  const [action, setAction] = useState('all');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        limit: String(PAGE_SIZE),
        offset: String(offset),
      });
      if (studentId !== 'all') params.set('studentId', studentId);
      if (action !== 'all') params.set('action', action);
      if (query.trim()) params.set('query', query.trim());

      const [logsRes, studentsRes] = await Promise.all([
        apiRequest<AuditLogResponse>(`/api/results/audit-logs?${params.toString()}`),
        apiRequest<{ students: StudentSummary[] }>('/api/students'),
      ]);
      setItems(logsRes.items);
      setTotal(logsRes.total);
      setStudents(studentsRes.students);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load result audit log.');
    } finally {
      setLoading(false);
    }
  }, [offset, studentId, action, query]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadLogs();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadLogs]);

  const endIndex = Math.min(offset + items.length, total);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          Results Audit Log
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          {currentUser.role === 'parent'
            ? 'Every PDF upload, replacement, deletion, grade edit, and verification for your linked students.'
            : 'Complete history of uploads, replacements, deletions, grade changes, and verifications.'}
        </p>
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

      <div className="flex flex-col gap-3 sm:flex-row">
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => {
              setOffset(0);
              setQuery(e.target.value);
            }}
            placeholder="Search course, institution, or filename"
            aria-label="Search result audit log"
            className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-white pl-10 pr-4 text-sm text-slate-900 placeholder:text-slate-400 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
          />
        </div>
        <select
          aria-label="Filter by student"
          value={studentId}
          onChange={(e) => {
            setOffset(0);
            setStudentId(e.target.value);
          }}
          className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-900 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
        >
          <option value="all">
            {currentUser.role === 'parent' ? 'All linked students' : 'All students'}
          </option>
          {students.map((s) => (
            <option key={s.id} value={s.id}>
              {s.displayName} (@{s.username})
            </option>
          ))}
        </select>
        <select
          aria-label="Filter by event"
          value={action}
          onChange={(e) => {
            setOffset(0);
            setAction(e.target.value);
          }}
          className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-900 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
        >
          {RESULT_AUDIT_ACTION_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        {loading ? (
          <div className="space-y-3 p-5">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-14 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            No result activity recorded yet.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {items.map((item) => {
              const d = item.details ?? {};
              const oldVal = d.oldValues ? formatGradeSnapshot(d.oldValues) : null;
              const newVal = d.newValues ? formatGradeSnapshot(d.newValues) : null;
              const contextLine = [
                item.targetDisplayName
                  ? `${item.targetDisplayName} (@${item.targetUsername})`
                  : null,
                d.institution ? String(d.institution) : null,
                d.academicYear ? String(d.academicYear) : null,
                d.semester ? String(d.semester) : null,
              ]
                .filter(Boolean)
                .join(' · ');

              return (
                <div key={item.id} className="space-y-1.5 p-4 sm:px-5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {formatAuditAction(item.action)}
                    </span>
                    <time className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                      {formatTimestamp(item.createdAt)}
                    </time>
                  </div>
                  {contextLine && (
                    <p className="text-xs text-slate-600 dark:text-slate-400">{contextLine}</p>
                  )}
                  {(oldVal || newVal) && (
                    <div className="space-y-0.5 rounded-xl bg-slate-50 p-2.5 font-mono text-xs text-slate-700 tabular-nums dark:bg-slate-950 dark:text-slate-300">
                      {oldVal && (
                        <p>
                          <span className="text-red-700 dark:text-red-400">Old:</span> {oldVal}
                        </p>
                      )}
                      {newVal && (
                        <p>
                          <span className="text-emerald-700 dark:text-emerald-400">New:</span> {newVal}
                        </p>
                      )}
                    </div>
                  )}
                  {typeof d.filename === 'string' && (
                    <p className="font-mono text-xs text-slate-500 dark:text-slate-400">
                      File: {d.filename}
                      {typeof d.sha256 === 'string'
                        ? ` · SHA-256: ${d.sha256.slice(0, 16)}…`
                        : ''}
                    </p>
                  )}
                  {typeof d.reason === 'string' && (
                    <p className="text-xs text-amber-700 dark:text-amber-400">
                      Reason: {d.reason.replace(/_/g, ' ')}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {total > 0 && (
        <div className="flex items-center justify-between gap-4 text-xs text-slate-600 dark:text-slate-400">
          <span className="font-mono tabular-nums">
            Showing {offset + 1}–{endIndex} of {total}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={offset === 0}
              onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_SIZE))}
              className="inline-flex min-h-[40px] items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 font-medium text-slate-700 disabled:opacity-40 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              Prev
            </button>
            <button
              type="button"
              disabled={offset + PAGE_SIZE >= total}
              onClick={() => setOffset((prev) => prev + PAGE_SIZE)}
              className="inline-flex min-h-[40px] items-center gap-1 rounded-xl border border-slate-200 bg-white px-3 font-medium text-slate-700 disabled:opacity-40 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200"
            >
              Next
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
