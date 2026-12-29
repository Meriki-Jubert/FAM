import {
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  BookOpenCheck,
  CalendarClock,
  CheckCircle2,
  DatabaseBackup,
  FileText,
  Flame,
  GraduationCap,
  HelpCircle,
  History,
  Link2,
  Minus,
  Scale,
  ScrollText,
  Snowflake,
  Sparkles,
  Timer,
  TrendingUp,
  Trophy,
  UserCheck,
  Users,
  Wrench,
} from 'lucide-react';
import { formatDurationShort, formatFileSize, formatRoleLabel, formatTimestamp } from '../lib/format';
import type { DashboardData, ParentChildDashboardCard } from '../types';
import { RoadmapSection } from './RoadmapSection';

function formatHoursCompact(hours: number): string {
  const rounded = Math.round(hours * 10) / 10;
  return `${rounded % 1 === 0 ? rounded.toFixed(0) : rounded.toFixed(1)}h`;
}

function ChildTrendBadge({ gpa }: { gpa: ParentChildDashboardCard['gpa'] }) {
  if (!gpa.hasVerifiedGpa || gpa.trend === 'none' || gpa.deltaGpa === null) {
    return null;
  }
  if (gpa.trend === 'up') {
    return (
      <span className="inline-flex items-center gap-0.5 text-xs font-semibold text-emerald-700 tabular-nums dark:text-emerald-400">
        <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />+{gpa.deltaGpa.toFixed(2)}
      </span>
    );
  }
  if (gpa.trend === 'down') {
    return (
      <span className="inline-flex items-center gap-0.5 text-xs font-semibold text-rose-700 tabular-nums dark:text-rose-400">
        <ArrowDownRight className="h-3.5 w-3.5" aria-hidden="true" />
        {gpa.deltaGpa.toFixed(2)}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-0.5 text-xs font-medium text-slate-500 tabular-nums dark:text-slate-400">
      <Minus className="h-3.5 w-3.5" aria-hidden="true" />
      0.00
    </span>
  );
}

interface RoleDashboardProps {
  data: DashboardData | null;
  loading: boolean;
  error: string | null;
  isPastYearView?: boolean;
  viewYear?: string;
  onRetry: () => void;
  onNavigate?: (tab: 'academics' | 'results' | 'gpa' | 'focus' | 'league' | 'planner' | 'quiz' | 'wrapped' | 'tools' | 'ai' | 'ai-providers' | 'history' | 'scales' | 'users' | 'links' | 'audit' | 'backups') => void;
}

export function RoleDashboard({
  data,
  loading,
  error,
  isPastYearView = false,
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

          <article
            aria-labelledby="admin-backup-heading"
            className={`rounded-2xl border p-5 ${
              data.backupStatus.status === 'failed'
                ? 'border-red-200 bg-red-50/70 dark:border-red-900/60 dark:bg-red-950/35'
                : data.backupStatus.lastSuccessAt
                  ? 'border-emerald-200 bg-emerald-50/60 dark:border-emerald-900/50 dark:bg-emerald-950/25'
                  : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
            }`}
          >
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <div
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                    data.backupStatus.status === 'failed'
                      ? 'bg-red-100 text-red-700 dark:bg-red-900/60 dark:text-red-300'
                      : data.backupStatus.lastSuccessAt
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/60 dark:text-emerald-300'
                        : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                >
                  {data.backupStatus.status === 'failed' ? (
                    <AlertTriangle className="h-5 w-5" aria-hidden="true" />
                  ) : data.backupStatus.lastSuccessAt ? (
                    <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
                  ) : (
                    <DatabaseBackup className="h-5 w-5" aria-hidden="true" />
                  )}
                </div>
                <div>
                  <h3
                    id="admin-backup-heading"
                    className="text-sm font-semibold text-slate-900 dark:text-slate-100"
                  >
                    Last Successful Backup
                  </h3>
                  <p className="mt-1 font-mono text-sm font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                    {data.backupStatus.lastSuccessAt
                      ? formatTimestamp(data.backupStatus.lastSuccessAt)
                      : 'No completed backup recorded yet'}
                  </p>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                    {data.backupStatus.lastArchiveName
                      ? `${data.backupStatus.lastArchiveName}${
                          data.backupStatus.lastArchiveSizeBytes !== null
                            ? ` · ${formatFileSize(data.backupStatus.lastArchiveSizeBytes)}`
                            : ''
                        }`
                      : 'Daily archive of PostgreSQL + result PDFs (keeps last 14 backups).'}
                  </p>
                </div>
              </div>
              <div className="text-left sm:text-right">
                <p className="text-xs text-slate-500 dark:text-slate-400">Archives stored</p>
                <p className="mt-0.5 font-mono text-sm font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                  {data.backupStatus.archiveCount} / {data.backupStatus.retentionLimit}
                </p>
                {data.backupStatus.lastAttemptAt && (
                  <p className="mt-1 font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                    Last attempt: {formatTimestamp(data.backupStatus.lastAttemptAt)}
                  </p>
                )}
              </div>
            </div>
            {data.backupStatus.status === 'failed' && data.backupStatus.lastError && (
              <p
                role="alert"
                className="mt-3 rounded-xl border border-red-200 bg-white/80 px-3 py-2 text-xs text-red-800 dark:border-red-900/60 dark:bg-slate-950/60 dark:text-red-200"
              >
                Latest backup failed: {data.backupStatus.lastError}
              </p>
            )}
            {onNavigate && (
              <div className="mt-4 flex justify-end border-t border-black/5 pt-3 dark:border-white/10">
                <button
                  type="button"
                  onClick={() => onNavigate('backups')}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-xs font-semibold text-slate-900 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
                >
                  <DatabaseBackup className="h-3.5 w-3.5" aria-hidden="true" />
                  Manage Backups &amp; Reset
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            )}
          </article>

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
              {!isPastYearView && (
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
              )}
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
                onClick={() => onNavigate('academics')}
                className="flex min-h-[56px] items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <GraduationCap className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  Academics
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
              {!isPastYearView && (
                <button
                  type="button"
                  onClick={() => onNavigate('planner')}
                  className="flex min-h-[56px] items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
                >
                  <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                    <CalendarClock className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                    Study Planner
                  </span>
                  <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                onClick={() => onNavigate('wrapped')}
                className="flex min-h-[56px] items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <BookOpenCheck className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  Semester Wrapped
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('tools')}
                className="flex min-h-[56px] items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <Wrench className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  Tool Centre
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('ai-providers')}
                className="flex min-h-[56px] items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <Sparkles className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  AI Providers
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
            <div className="space-y-4">
              {!isPastYearView && (() => {
                const activeStudiers = (data.childCards ?? []).filter(
                  (c) => c.liveStatus.status === 'studying',
                );
                if (activeStudiers.length === 0) return null;
                return (
                  <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-emerald-200 bg-emerald-50/70 px-4 py-3 text-sm text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200">
                    <Timer className="h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                    <span className="font-semibold">Studying now:</span>
                    <span>
                      {activeStudiers
                        .map((c) =>
                          c.liveStatus.courseCode
                            ? `${c.displayName} (${c.liveStatus.courseCode} · ${formatDurationShort(c.liveStatus.elapsedSeconds)})`
                            : c.displayName,
                        )
                        .join(', ')}
                    </span>
                  </div>
                );
              })()}

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {(data.childCards ?? []).map((card) => {
                  const studyBarPct = Math.min(100, Math.max(0, card.study.goalPercent));
                  const cardPastYear = Boolean(isPastYearView || card.isPastYearView);
                  const academicMeta = [card.programLevel, card.department].filter(Boolean).join(' · ');
                  return (
                    <article
                      key={card.studentId}
                      className="flex flex-col rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h3 className="truncate text-base font-semibold text-slate-900 dark:text-slate-100">
                            {card.displayName}
                          </h3>
                          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                            @{card.username}
                            {card.relationship ? ` · ${card.relationship}` : ''}
                            {!card.isActive ? ' · Disabled' : ''}
                          </p>
                          {academicMeta && (
                            <p className="mt-0.5 truncate text-xs font-medium text-slate-600 dark:text-slate-300">
                              {academicMeta}
                              {card.academicYear ? ` · ${card.academicYear}` : ''}
                            </p>
                          )}
                        </div>
                        {!cardPastYear ? (
                          <span
                            className={`inline-flex shrink-0 items-center gap-1.5 text-xs font-semibold ${
                              card.liveStatus.status === 'studying'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : card.liveStatus.status === 'paused'
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            <span
                              className={`h-2 w-2 rounded-full ${
                                card.liveStatus.status === 'studying'
                                  ? 'animate-pulse bg-emerald-500'
                                  : card.liveStatus.status === 'paused'
                                    ? 'bg-amber-500'
                                    : 'bg-slate-300 dark:bg-slate-600'
                              }`}
                              aria-hidden="true"
                            />
                            {card.liveStatus.status === 'studying'
                              ? `Studying ${card.liveStatus.courseCode ?? ''}`.trim()
                              : card.liveStatus.status === 'paused'
                                ? 'Session paused'
                                : 'Not studying'}
                          </span>
                        ) : (
                          <span className="shrink-0 font-mono text-xs font-medium text-amber-700 tabular-nums dark:text-amber-400">
                            {card.academicYear ?? 'Archived'}
                          </span>
                        )}
                      </div>

                      {!cardPastYear && card.liveStatus.status === 'studying' && (
                        <p className="mt-2 rounded-xl bg-emerald-50 px-3 py-1.5 text-xs text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">
                          Live: {card.liveStatus.courseName ?? card.liveStatus.courseCode ?? 'Course'} ·{' '}
                          <span className="font-mono tabular-nums">
                            {formatDurationShort(card.liveStatus.elapsedSeconds)}
                          </span>
                          {card.liveStatus.checkinPending ? ' · Check-in waiting' : ''}
                        </p>
                      )}

                      <div className="mt-4 grid grid-cols-2 gap-3">
                        <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/50">
                          <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                            Latest verified GPA
                          </p>
                          {card.gpa.hasVerifiedGpa && card.gpa.latestGpa !== null ? (
                            <>
                              <div className="mt-1 flex flex-wrap items-baseline gap-2">
                                <span className="font-mono text-xl font-bold text-slate-900 tabular-nums dark:text-slate-100">
                                  {card.gpa.latestGpa.toFixed(2)}
                                </span>
                                {card.gpa.maxGpa !== null && (
                                  <span className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                                    / {card.gpa.maxGpa}
                                  </span>
                                )}
                                <ChildTrendBadge gpa={card.gpa} />
                              </div>
                              <p className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400">
                                {card.gpa.latestSemesterLabel ?? card.gpa.scaleName ?? 'Verified'}
                              </p>
                            </>
                          ) : (
                            <>
                              <p className="mt-1 text-sm font-semibold text-slate-700 dark:text-slate-300">
                                No verified GPA yet
                              </p>
                              <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                                {card.gpa.unverifiedResultCount > 0
                                  ? `${card.gpa.unverifiedResultCount} awaiting verification`
                                  : 'No verified results'}
                              </p>
                            </>
                          )}
                        </div>

                        <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/50">
                          <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                            Study streak
                          </p>
                          <div className="mt-1 flex items-center gap-1.5">
                            <Flame
                              className={`h-4 w-4 shrink-0 ${
                                card.streak.currentStreak > 0
                                  ? 'text-amber-500'
                                  : 'text-slate-400 dark:text-slate-500'
                              }`}
                              aria-hidden="true"
                            />
                            <span className="font-mono text-xl font-bold text-slate-900 tabular-nums dark:text-slate-100">
                              {card.streak.currentStreak}d
                            </span>
                          </div>
                          <p className="mt-0.5 flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                            {card.streak.freezeAvailableThisWeek ? (
                              <>
                                <Snowflake className="h-3 w-3 text-sky-500" aria-hidden="true" />
                                Freeze ready
                              </>
                            ) : (
                              'Freeze used this week'
                            )}
                          </p>
                        </div>
                      </div>

                      <div className="mt-4">
                        <div className="flex items-baseline justify-between gap-2 text-xs">
                          <span className="font-medium text-slate-700 dark:text-slate-300">
                            This week vs target
                          </span>
                          <span className="font-mono text-slate-600 tabular-nums dark:text-slate-400">
                            {formatHoursCompact(card.study.weekHours)} /{' '}
                            {formatHoursCompact(card.study.weeklyTargetHours)} ({Math.round(card.study.goalPercent)}%)
                          </span>
                        </div>
                        <div
                          className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800"
                          role="progressbar"
                          aria-valuenow={Math.round(studyBarPct)}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-label={`${card.displayName} weekly study progress`}
                        >
                          <div
                            className={`h-full rounded-full transition-all ${
                              card.study.goalPercent >= 100
                                ? 'bg-emerald-500'
                                : 'bg-[#0F2942] dark:bg-blue-500'
                            }`}
                            style={{ width: `${studyBarPct}%` }}
                          />
                        </div>
                        <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                          {card.study.weekLabel}
                        </p>
                      </div>

                      <div className="mt-4 border-t border-slate-100 pt-3 dark:border-slate-800">
                        <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                          Weak courses ({card.weakCourses.length})
                        </p>
                        {card.weakCourses.length === 0 ? (
                          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                            No weak courses flagged from verified results.
                          </p>
                        ) : (
                          <ul className="mt-1.5 space-y-1">
                            {card.weakCourses.map((wc) => (
                              <li
                                key={wc.courseCode}
                                className="flex items-center justify-between gap-2 text-xs"
                              >
                                <span className="truncate text-slate-700 dark:text-slate-300">
                                  <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                                    {wc.courseCode}
                                  </span>{' '}
                                  {wc.courseName}
                                </span>
                                <span className="shrink-0 font-mono font-semibold text-rose-700 dark:text-rose-400">
                                  {wc.grade}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>

                      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                        <p className="font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                          Last sign-in: {formatTimestamp(card.lastLoginAt)}
                        </p>
                        {onNavigate && (
                          <div className="flex items-center gap-3">
                            <button
                              type="button"
                              onClick={() => onNavigate('results')}
                              className="text-xs font-semibold text-[#0F2942] hover:underline dark:text-blue-400"
                            >
                              Results
                            </button>
                            <button
                              type="button"
                              onClick={() => onNavigate('gpa')}
                              className="text-xs font-semibold text-[#0F2942] hover:underline dark:text-blue-400"
                            >
                              GPA
                            </button>
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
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
              {!isPastYearView && (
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
              )}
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
                onClick={() => onNavigate('academics')}
                className="flex min-h-[56px] items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <GraduationCap className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  Academics
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
              {!isPastYearView && (
                <button
                  type="button"
                  onClick={() => onNavigate('planner')}
                  className="flex min-h-[56px] items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
                >
                  <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                    <CalendarClock className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                    Study Planner
                  </span>
                  <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                onClick={() => onNavigate('wrapped')}
                className="flex min-h-[56px] items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <BookOpenCheck className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  Semester Wrapped
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('tools')}
                className="flex min-h-[56px] items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <Wrench className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  Tool Centre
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
              {!isPastYearView && (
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
              )}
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
              <button
                type="button"
                onClick={() => onNavigate('academics')}
                className="flex min-h-[56px] w-full items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <GraduationCap className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  Academics
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
              {!isPastYearView && (
                <button
                  type="button"
                  onClick={() => onNavigate('planner')}
                  className="flex min-h-[56px] w-full items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
                >
                  <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                    <CalendarClock className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                    Study Planner
                  </span>
                  <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
                </button>
              )}
              {!isPastYearView && (
                <button
                  type="button"
                  onClick={() => onNavigate('quiz')}
                  className="flex min-h-[56px] w-full items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
                >
                  <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                    <HelpCircle className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                    Quiz Room
                  </span>
                  <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                onClick={() => onNavigate('wrapped')}
                className="flex min-h-[56px] w-full items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <BookOpenCheck className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  Semester Wrapped
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onNavigate('tools')}
                className="flex min-h-[56px] w-full items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
              >
                <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                  <Wrench className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                  Tool Centre
                </span>
                <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
              </button>
              {!isPastYearView && (
                <button
                  type="button"
                  onClick={() => onNavigate('ai')}
                  className="flex min-h-[56px] w-full items-center justify-between rounded-2xl border border-slate-200 bg-white px-5 py-3 text-left transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:bg-slate-800/80"
                >
                  <span className="flex items-center gap-3 text-sm font-medium text-slate-900 dark:text-slate-100">
                    <Sparkles className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
                    AI Study Tutor
                  </span>
                  <ArrowRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
                </button>
              )}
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
