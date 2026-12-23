import { AlertCircle, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import {
  AUDIT_ACTION_OPTIONS,
  formatAuditAction,
  formatGradeSnapshot,
  formatTimestamp,
} from '../../lib/format';
import type { AuditLogItem, AuditLogResponse, AuditOutcome } from '../../types';

const PAGE_SIZE = 20;

export function AuditLogPanel() {
  const [items, setItems] = useState<AuditLogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [action, setAction] = useState('all');
  const [outcome, setOutcome] = useState<'all' | AuditOutcome>('all');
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
      if (action !== 'all') params.set('action', action);
      if (outcome !== 'all') params.set('outcome', outcome);
      if (query.trim()) params.set('query', query.trim());

      const res = await apiRequest<AuditLogResponse>(`/api/admin/audit-logs?${params.toString()}`);
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load audit log.');
    } finally {
      setLoading(false);
    }
  }, [offset, action, outcome, query]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadLogs();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadLogs]);

  const outcomeClass = (value: AuditOutcome): string => {
    if (value === 'success') return 'text-emerald-700 dark:text-emerald-400';
    if (value === 'denied') return 'text-amber-700 dark:text-amber-400';
    return 'text-red-700 dark:text-red-400';
  };

  const endIndex = Math.min(offset + items.length, total);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          Audit Log
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Record of sign-in attempts, permission denials, password resets, account toggles, and family link changes.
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
            placeholder="Search username, IP, or details"
            aria-label="Search audit log"
            className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-white pl-10 pr-4 text-sm text-slate-900 placeholder:text-slate-400 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500"
          />
        </div>
        <select
          aria-label="Filter by event"
          value={action}
          onChange={(e) => {
            setOffset(0);
            setAction(e.target.value);
          }}
          className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-900 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
        >
          {AUDIT_ACTION_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter by outcome"
          value={outcome}
          onChange={(e) => {
            setOffset(0);
            setOutcome(e.target.value as 'all' | AuditOutcome);
          }}
          className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-900 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
        >
          <option value="all">All outcomes</option>
          <option value="success">Success</option>
          <option value="failure">Failure</option>
          <option value="denied">Denied</option>
        </select>
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        {loading ? (
          <div className="space-y-3 p-5">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="h-12 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            No audit events match your current filters.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {items.map((item) => {
              const summaryParts = [
                item.actorUsername ? `Actor: @${item.actorUsername}` : 'Actor: system/anonymous',
                item.targetUsername ? `Target: @${item.targetUsername}` : null,
                item.ipAddress ? `IP: ${item.ipAddress}` : null,
              ].filter(Boolean);
              const d = item.details ?? {};
              const oldVal = d.oldValues ? formatGradeSnapshot(d.oldValues) : null;
              const newVal = d.newValues ? formatGradeSnapshot(d.newValues) : null;
              const detailEntries = Object.entries(d)
                .filter(([k]) => !['oldValues', 'newValues', 'filename', 'sha256'].includes(k))
                .map(([k, v]) =>
                  typeof v === 'object' && v !== null
                    ? `${k}: ${JSON.stringify(v)}`
                    : `${k}: ${String(v)}`,
                );

              return (
                <div key={item.id} className="space-y-1.5 p-4 sm:px-5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {formatAuditAction(item.action)}
                      </span>
                      <span className={`text-xs font-medium capitalize ${outcomeClass(item.outcome)}`}>
                        {item.outcome}
                      </span>
                    </div>
                    <time className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                      {formatTimestamp(item.createdAt)}
                    </time>
                  </div>
                  <p className="font-mono text-xs text-slate-600 tabular-nums dark:text-slate-400">
                    {summaryParts.join(' · ')}
                  </p>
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
                  {detailEntries.length > 0 && (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {detailEntries.join(' · ')}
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
