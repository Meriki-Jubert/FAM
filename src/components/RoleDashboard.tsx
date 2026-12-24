import { ArrowRight, FileText, History, Link2, Scale, ScrollText, Timer, TrendingUp, Trophy, UserCheck, Users } from 'lucide-react';
import { formatRoleLabel, formatTimestamp } from '../lib/format';
import type { DashboardData } from '../types';
import { RoadmapSection } from './RoadmapSection';

interface RoleDashboardProps {
  data: DashboardData | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onNavigate?: (tab: 'results' | 'gpa' | 'focus' | 'league' | 'history' | 'scales' | 'users' | 'links' | 'audit') => void;
}

export function RoleDashboard({
  data,
  loading,
  error,
  onRetry,
  onNavigate,
}: RoleDashboardProps) {
  if (loading) {
    return (
      <div className="space-y-6" aria-busy="true">
        <div className="h-24 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/70" />
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {[1, 2, 3, 4].map((n) => (
            <div
              key={n}
              className="h-24 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/70"
            />
          ))}
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-900 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200">
        <p className="font-semibold">Unable to load dashboard</p>
        <p className="mt-1">{error ?? 'Unexpected error loading overview.'}</p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-4 min-h-[44px] rounded-xl bg-red-900 px-4 text-sm font-medium text-white hover:bg-red-800 dark:bg-red-200 dark:text-red-950 dark:hover:bg-red-100"
        >
          Retry
        </button>
      </div>
    );
  }

  const { user } = data;

  return (
    <div className="space-y-8">
      <section className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
          {formatRoleLabel(user.role)} · @{user.username}
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
          Welcome, {user.displayName}
        </h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-600 dark:text-slate-400">
          {user.role === 'admin' &&
            'Manage family accounts, link parents to students, assign grading scales, inspect submitted result PDFs, and review the full audit log.'}
          {user.role === 'parent' &&
            'Review results, verified grades, examination PDFs, and activity history for the students linked to your account.'}
          {user.role === 'student' &&
            'Upload result PDFs, enter course grades using your assigned grading scale, and verify them when ready.'}
        </p>
      </section>

      {data.role === 'admin' && (
        <section aria-labelledby="admin-overview-heading" className="space-y-4">
          <h2
            id="admin-overview-heading"
            className="text-base font-semibold tracking-tight text-slate-900 dark:text-slate-100"
          >
            Family Directory Summary
          </h2>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <p className="text-xs text-slate-500 dark:text-slate-400">Active users</p>
              <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                {data.stats.activeUsers}
              </p>
              <p className="mt-1 text-xs text-slate-500 tabular-nums dark:text-slate-400">
                {data.stats.disabledUsers} disabled
              </p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <p className="text-xs text-slate-500 dark:text-slate-400">Students</p>
              <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                {data.stats.students}
              </p>
              <p className="mt-1 text-xs text-slate-500 tabular-nums dark:text-slate-400">
                {data.stats.parents} parents
              </p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <p className="text-xs text-slate-500 dark:text-slate-400">Family links</p>
              <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                {data.stats.familyLinks}
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Parent–student pairs
              </p>
            </div>
            <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <p className="text-xs text-slate-500 dark:text-slate-400">Active sessions</p>
              <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                {data.stats.activeSessions}
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Stored in PostgreSQL
              </p>
            </div>
          </div>

          {onNavigate && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <button
                type="button"
                onClick={() => onNavigate('results')}
                className="flex min-h-[56px] items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <FileText className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  Results
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('gpa')}
                className="flex min-h-[56px] items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <TrendingUp className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  GPA &amp; Analytics
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('focus')}
                className="flex min-h-[56px] items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <Timer className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  Focus Timer
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('league')}
                className="flex min-h-[56px] items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <Trophy className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  Family League
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('scales')}
                className="flex min-h-[56px] items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <Scale className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  Grading Scales
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('users')}
                className="flex min-h-[56px] items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <Users className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  Manage Users
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('links')}
                className="flex min-h-[56px] items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <Link2 className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  Family Links
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('audit')}
                className="flex min-h-[56px] items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <ScrollText className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  Audit Log
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
            </div>
          )}
        </section>
      )}

      {data.role === 'parent' && (
        <section aria-labelledby="linked-students-heading" className="space-y-4">
          <h2
            id="linked-students-heading"
            className="text-base font-semibold tracking-tight text-slate-900 dark:text-slate-100"
          >
            Linked Students
          </h2>
          {data.linkedStudents.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
              No students are linked to your account yet. Ask the family administrator to link your profile under Family Links.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {data.linkedStudents.map((student) => (
                <article
                  key={student.id}
                  className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                        {student.displayName}
                      </h3>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        @{student.username}
                        {student.relationship ? ` · ${student.relationship}` : ''}
                      </p>
                    </div>
                    <span
                      className={`text-xs font-medium ${
                        student.isActive
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-red-700 dark:text-red-400'
                      }`}
                    >
                      {student.isActive ? 'Active' : 'Disabled'}
                    </span>
                  </div>
                  <p className="mt-4 border-t border-slate-100 pt-3 font-mono text-xs text-slate-500 tabular-nums dark:border-slate-800 dark:text-slate-400">
                    Last sign-in: {formatTimestamp(student.lastLoginAt)}
                  </p>
                </article>
              ))}
            </div>
          )}
          {onNavigate && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <button
                type="button"
                onClick={() => onNavigate('results')}
                className="flex min-h-[56px] items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <FileText className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  View Results &amp; PDFs
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('gpa')}
                className="flex min-h-[56px] items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <TrendingUp className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  GPA &amp; Analytics
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('focus')}
                className="flex min-h-[56px] items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <Timer className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  Study Hours
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('league')}
                className="flex min-h-[56px] items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <Trophy className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  Family League
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('history')}
                className="flex min-h-[56px] items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <History className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  Results Activity Log
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
            </div>
          )}
        </section>
      )}

      {data.role === 'student' && (
        <section aria-labelledby="linked-parents-heading" className="space-y-4">
          {onNavigate && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <button
                type="button"
                onClick={() => onNavigate('results')}
                className="flex min-h-[56px] w-full items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <FileText className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  My Results &amp; PDFs
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('gpa')}
                className="flex min-h-[56px] w-full items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <TrendingUp className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  GPA &amp; Analytics
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('focus')}
                className="flex min-h-[56px] w-full items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <Timer className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  Focus Timer
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('league')}
                className="flex min-h-[56px] w-full items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <Trophy className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  Family League
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
            </div>
          )}
          <h2
            id="linked-parents-heading"
            className="text-base font-semibold tracking-tight text-slate-900 dark:text-slate-100"
          >
            Linked Parents & Guardians
          </h2>
          {data.linkedParents.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
              No parent or guardian accounts are linked to your profile yet.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {data.linkedParents.map((parent) => (
                <article
                  key={parent.id}
                  className="flex items-center gap-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
                >
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                    <UserCheck className="h-5 w-5" aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {parent.displayName}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      @{parent.username} · {parent.relationship}
                    </p>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      <RoadmapSection role={user.role} />
    </div>
  );
}
