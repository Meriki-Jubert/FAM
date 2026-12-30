import {
  AlertCircle,
  Award,
  Clock,
  Flame,
  Gift,
  GraduationCap,
  Moon,
  RefreshCw,
  Save,
  ShieldCheck,
  Sunrise,
  Target,
  TrendingUp,
  Trophy,
} from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import { cachedApiGet } from '../../lib/offlineSync';
import type {
  FamilyLeagueDTO,
  LeagueBadgeId,
  LeagueBoardEntry,
  User,
} from '../../types';

interface LeaguePanelProps {
  currentUser: User;
  isPastYearView?: boolean;
  viewYear?: string;
}

type BoardKey = 'studyHours' | 'gpa' | 'mostImproved' | 'streaks' | 'goalCrusher';

const BOARD_META: Array<{
  key: BoardKey;
  label: string;
  subtitle: string;
  emptyText: string;
  Icon: typeof Clock;
}> = [
  {
    key: 'studyHours',
    label: 'Study Hours',
    subtitle: 'Weekly total · Resets Monday (Africa/Douala)',
    emptyText: 'No study sessions logged this week yet. Start a focus timer to claim the first spot!',
    Icon: Clock,
  },
  {
    key: 'gpa',
    label: 'GPA (% of Max)',
    subtitle: 'Verified results only · Normalized so different scales compare fairly',
    emptyText: 'No verified GPA results yet. Verify a semester transcript to join this board.',
    Icon: GraduationCap,
  },
  {
    key: 'mostImproved',
    label: 'Most Improved',
    subtitle: 'Change vs own previous verified semester (% of scale max)',
    emptyText: 'Needs at least two verified semesters for a student to measure improvement.',
    Icon: TrendingUp,
  },
  {
    key: 'streaks',
    label: 'Streaks',
    subtitle: '20+ min per day · 1 automatic freeze per week',
    emptyText: 'No active study streaks yet. Study 20 minutes today to start Day 1!',
    Icon: Flame,
  },
  {
    key: 'goalCrusher',
    label: 'Goal Crusher',
    subtitle: '% of each student’s own weekly study target',
    emptyText: 'No weekly goal progress recorded yet. Log study time to start climbing.',
    Icon: Target,
  },
];

function badgeIcon(id: LeagueBadgeId) {
  if (id === 'night_owl') return Moon;
  if (id === 'early_bird') return Sunrise;
  if (id === 'seven_day_fire') return Flame;
  if (id === 'comeback_kid') return Award;
  return Target;
}

function BoardCard({
  title,
  subtitle,
  emptyText,
  Icon,
  entries,
  currentUserId,
}: {
  title: string;
  subtitle: string;
  emptyText: string;
  Icon: typeof Clock;
  entries: LeagueBoardEntry[];
  currentUserId: string;
}) {
  return (
    <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <div className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
        <div className="flex items-center gap-2">
          <Icon className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{title}</h3>
        </div>
        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>
      </div>

      {entries.length === 0 ? (
        <div className="px-5 py-8 text-center">
          <p className="text-sm text-slate-500 dark:text-slate-400">{emptyText}</p>
        </div>
      ) : (
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {entries.map((entry) => {
            const isMe = entry.studentId === currentUserId;
            return (
              <div
                key={entry.studentId}
                className={`flex items-center justify-between gap-3 px-5 py-3.5 ${
                  isMe ? 'bg-slate-50 dark:bg-slate-800/40' : ''
                }`}
              >
                <div className="flex min-w-0 items-center gap-3">
                  <span
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg font-mono text-xs font-bold tabular-nums ${
                      entry.rank === 1
                        ? 'bg-[#0F2942] text-white dark:bg-blue-500 dark:text-slate-950'
                        : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                    }`}
                  >
                    #{entry.rank}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {entry.displayName}
                      {isMe ? ' (You)' : ''}
                    </p>
                    <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                      {entry.detail ?? `@${entry.username}`}
                    </p>
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <p className="font-mono text-sm font-bold text-slate-900 tabular-nums dark:text-slate-100">
                    {entry.displayValue}
                  </p>
                  {entry.gapToNextLabel && (
                    <p className="font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                      {entry.gapToNextLabel}
                    </p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function LeaguePanel({
  currentUser,
  isPastYearView = false,
  viewYear,
}: LeaguePanelProps) {
  const canEditGoal = (currentUser.role === 'admin' || currentUser.role === 'parent') && !isPastYearView;

  const [data, setData] = useState<FamilyLeagueDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [selectedBoard, setSelectedBoard] = useState<BoardKey>('studyHours');

  // Shared Family Goal editor (admin / parent only)
  const [editingGoal, setEditingGoal] = useState(false);
  const [goalHoursInput, setGoalHoursInput] = useState('25');
  const [goalRewardInput, setGoalRewardInput] = useState('');
  const [savingGoal, setSavingGoal] = useState(false);

  const loadLeague = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { data: res } = await cachedApiGet<{ data: FamilyLeagueDTO }>('/api/league');
      setData(res.data);
      if (!editingGoal) {
        setGoalHoursInput(String(res.data.familyGoal.weeklyHoursTarget));
        setGoalRewardInput(res.data.familyGoal.rewardText);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load Family League.');
    } finally {
      setLoading(false);
    }
  }, [editingGoal]);

  useEffect(() => {
    void loadLeague();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSaveFamilyGoal = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const hours = Number(goalHoursInput);
    if (!Number.isFinite(hours) || hours < 1 || hours > 500) {
      setError('Weekly family goal must be between 1 and 500 hours.');
      return;
    }
    if (!goalRewardInput.trim()) {
      setError('Enter a reward for reaching the shared family goal.');
      return;
    }
    setSavingGoal(true);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest('/api/league/family-goal', {
        method: 'PUT',
        body: JSON.stringify({
          weeklyHoursTarget: hours,
          rewardText: goalRewardInput.trim(),
        }),
      });
      setEditingGoal(false);
      setFeedback('Updated shared family weekly goal and reward.');
      await loadLeague();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update family goal.');
    } finally {
      setSavingGoal(false);
    }
  };

  const activeBoardMeta = BOARD_META.find((b) => b.key === selectedBoard) ?? BOARD_META[0];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Family League
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Students only on leaderboards · Weeks reset Monday ({data?.timezone ?? 'Africa/Douala'})
            {data ? ` · ${data.weekLabel}` : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadLeague()}
          disabled={loading}
          className="inline-flex min-h-[44px] items-center justify-center gap-2 self-start rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-60 sm:self-auto dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh
        </button>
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

      {feedback && (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-200"
        >
          {feedback}
        </div>
      )}

      {loading && !data ? (
        <div className="space-y-4" aria-busy="true">
          <div className="h-32 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/70" />
          <div className="h-56 animate-pulse rounded-2xl bg-slate-200/70 dark:bg-slate-800/70" />
        </div>
      ) : data ? (
        <>
          {isPastYearView &&
            data.boards.studyHours.length === 0 &&
            data.boards.gpa.length === 0 &&
            data.boards.mostImproved.length === 0 &&
            data.boards.streaks.length === 0 &&
            data.boards.goalCrusher.length === 0 &&
            data.profiles.every((p) => p.totalXp === 0 && p.weekHours === 0) && (
              <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center dark:border-slate-800 dark:bg-slate-900">
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  No records for this year
                </p>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  No verified GPA results or study hours were recorded in {viewYear ?? 'this academic year'}.
                </p>
              </div>
            )}

          {/* Shared Family Goal */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-6 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#0F2942] text-white dark:bg-blue-500 dark:text-slate-950">
                  <Gift className="h-5 w-5" aria-hidden="true" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Shared Family Goal
                  </h2>
                  <p className="mt-0.5 text-sm text-slate-600 dark:text-slate-300">
                    Reward: <span className="font-semibold">{data.familyGoal.rewardText}</span>
                  </p>
                </div>
              </div>
              {canEditGoal && !editingGoal && (
                <button
                  type="button"
                  onClick={() => setEditingGoal(true)}
                  className="min-h-[40px] rounded-xl border border-slate-300 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  Edit family goal
                </button>
              )}
            </div>

            {editingGoal && canEditGoal ? (
              <form
                onSubmit={(e) => void handleSaveFamilyGoal(e)}
                className="mt-4 grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:grid-cols-12 dark:border-slate-800 dark:bg-slate-950/50"
              >
                <div className="sm:col-span-3">
                  <label
                    htmlFor="fg-family-hours"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    Weekly hours
                  </label>
                  <input
                    id="fg-family-hours"
                    type="number"
                    min="1"
                    max="500"
                    step="0.5"
                    required
                    value={goalHoursInput}
                    onChange={(e) => setGoalHoursInput(e.target.value)}
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 tabular-nums dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                </div>
                <div className="sm:col-span-6">
                  <label
                    htmlFor="fg-family-reward"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    Reward
                  </label>
                  <input
                    id="fg-family-reward"
                    type="text"
                    required
                    maxLength={160}
                    value={goalRewardInput}
                    onChange={(e) => setGoalRewardInput(e.target.value)}
                    placeholder="e.g. Family pizza & movie night"
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                </div>
                <div className="flex items-end gap-2 sm:col-span-3">
                  <button
                    type="submit"
                    disabled={savingGoal}
                    className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#0F2942] px-3 text-sm font-semibold text-white hover:bg-[#173a5d] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950"
                  >
                    <Save className="h-4 w-4" aria-hidden="true" />
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingGoal(false);
                      setGoalHoursInput(String(data.familyGoal.weeklyHoursTarget));
                      setGoalRewardInput(data.familyGoal.rewardText);
                    }}
                    className="min-h-[44px] rounded-xl border border-slate-300 px-3 text-sm text-slate-700 dark:border-slate-700 dark:text-slate-300"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            ) : (
              <div className="mt-4 space-y-2">
                <div className="flex items-baseline justify-between gap-2 font-mono text-xs tabular-nums">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {data.familyGoal.currentWeekHours.toFixed(1)}h / {data.familyGoal.weeklyHoursTarget}h
                  </span>
                  <span
                    className={
                      data.familyGoal.achieved
                        ? 'font-semibold text-emerald-700 dark:text-emerald-400'
                        : 'text-slate-500 dark:text-slate-400'
                    }
                  >
                    {data.familyGoal.achieved
                      ? 'Goal achieved!'
                      : `${data.familyGoal.remainingHours.toFixed(1)}h remaining (${data.familyGoal.progressPercent.toFixed(1)}%)`}
                  </span>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                  <div
                    className={`h-full rounded-full transition-all ${
                      data.familyGoal.achieved
                        ? 'bg-emerald-600 dark:bg-emerald-400'
                        : 'bg-[#0F2942] dark:bg-blue-400'
                    }`}
                    style={{ width: `${data.familyGoal.progressPercent}%` }}
                  />
                </div>
              </div>
            )}
          </section>

          {/* Leaderboards (Students only) */}
          <section className="space-y-4">
            <div className="overflow-x-auto pb-1">
              <div
                className="inline-flex min-w-full gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1 sm:min-w-0 dark:border-slate-800 dark:bg-slate-900"
                role="tablist"
                aria-label="League leaderboards"
              >
                {BOARD_META.map(({ key, label, Icon }) => {
                  const active = selectedBoard === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setSelectedBoard(key)}
                      className={`inline-flex min-h-[40px] shrink-0 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors ${
                        active
                          ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                          : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <BoardCard
              title={activeBoardMeta.label}
              subtitle={activeBoardMeta.subtitle}
              emptyText={activeBoardMeta.emptyText}
              Icon={activeBoardMeta.Icon}
              entries={data.boards[activeBoardMeta.key]}
              currentUserId={currentUser.id}
            />
          </section>

          {/* Weekly Champion + Past Winners */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
              <div className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
                <div className="flex items-center gap-2">
                  <Trophy className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Weekly Champion Race
                  </h2>
                </div>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  40% XP (max 1,260/wk) + 40% goal % + 20% streak days (out of 7)
                </p>
              </div>
              {data.championStandings.length === 0 ? (
                <p className="px-5 py-8 text-center text-sm text-slate-500 dark:text-slate-400">
                  No Weekly Champion scores yet this week. Start studying to enter the race!
                </p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.championStandings.map((cs) => (
                    <div key={cs.studentId} className="px-5 py-3.5">
                      <div className="flex items-baseline justify-between gap-2">
                        <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                          <span className="mr-2 font-mono text-xs text-slate-500 dark:text-slate-400">
                            #{cs.rank}
                          </span>
                          {cs.displayName}
                          {cs.studentId === currentUser.id ? ' (You)' : ''}
                        </p>
                        <span className="shrink-0 font-mono text-sm font-bold text-[#0F2942] tabular-nums dark:text-blue-400">
                          {cs.totalScore.toFixed(1)} pts
                        </span>
                      </div>
                      <p className="mt-1 font-mono text-[11px] leading-relaxed text-slate-600 tabular-nums dark:text-slate-400">
                        {cs.maths}
                      </p>
                      {cs.gapToNextLabel && (
                        <p className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                          {cs.gapToNextLabel}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
              <div className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Past Weekly Champions
                </h2>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  Locked in automatically after each Monday reset
                </p>
              </div>
              {data.pastChampions.length === 0 ? (
                <p className="px-5 py-8 text-center text-sm text-slate-500 dark:text-slate-400">
                  No completed weeks archived yet. Past winners will appear here after Sunday night.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.pastChampions.map((pc) => (
                    <div
                      key={pc.weekStart}
                      className="flex items-center justify-between gap-3 px-5 py-3.5"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {pc.winnerNames.join(' & ')}
                          {pc.isTie ? ' (Tie)' : ''}
                        </p>
                        <p className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                          {pc.weekLabel}
                        </p>
                      </div>
                      <span className="shrink-0 font-mono text-sm font-bold text-amber-700 tabular-nums dark:text-amber-400">
                        {pc.totalScore.toFixed(1)} pts
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          {/* Student XP, Streaks & Badges */}
          <section className="space-y-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Student XP, Streaks &amp; Badges
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                1 XP per focus minute (max 180 XP/day) · Deleted sessions remove their XP · 20+ min/day streak with 1 auto-freeze/week.
              </p>
            </div>

            {data.profiles.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
                No active student accounts yet.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {data.profiles.map((p) => (
                  <article
                    key={p.studentId}
                    className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {p.displayName}
                          {p.studentId === currentUser.id ? ' (You)' : ''}
                        </h3>
                        <p className="font-mono text-xs text-slate-500 dark:text-slate-400">
                          @{p.username}
                        </p>
                      </div>
                      <div className="text-right font-mono text-xs tabular-nums">
                        <p className="text-sm font-bold text-[#0F2942] dark:text-blue-400">
                          {p.weekXp} XP <span className="font-normal text-slate-500">this wk</span>
                        </p>
                        <p className="text-slate-500 dark:text-slate-400">
                          Today: {p.todayXp}/180 · Total: {p.totalXp}
                        </p>
                      </div>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 border-y border-slate-100 py-2.5 text-xs text-slate-600 dark:border-slate-800 dark:text-slate-300">
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        <Flame className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                        {p.currentStreak}-day streak (best {p.longestStreak}d)
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <ShieldCheck className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                        {p.freezeUsedDateThisWeek
                          ? `Freeze used (${p.freezeUsedDateThisWeek})`
                          : '1 weekly freeze ready'}
                      </span>
                    </div>

                    <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {p.badges.map((b) => {
                        const Icon = badgeIcon(b.id);
                        return (
                          <div
                            key={b.id}
                            title={b.description}
                            className={`rounded-xl border px-3 py-2.5 ${
                              b.earned
                                ? 'border-emerald-200 bg-emerald-50/70 dark:border-emerald-900/60 dark:bg-emerald-950/30'
                                : 'border-slate-200 bg-slate-50/60 opacity-75 dark:border-slate-800 dark:bg-slate-950/40'
                            }`}
                          >
                            <div className="flex items-center gap-2">
                              <Icon
                                className={`h-3.5 w-3.5 shrink-0 ${
                                  b.earned
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : 'text-slate-400'
                                }`}
                                aria-hidden="true"
                              />
                              <p
                                className={`text-xs font-semibold ${
                                  b.earned
                                    ? 'text-emerald-900 dark:text-emerald-200'
                                    : 'text-slate-600 dark:text-slate-400'
                                }`}
                              >
                                {b.label}
                              </p>
                            </div>
                            <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-400">
                              {b.earnedDetail}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}
