import { Calculator, Clock, RefreshCw, Compass, Wrench, Sparkles } from 'lucide-react';
import type { UserRole } from '../types';

interface RoadmapItem {
  phase: string;
  title: string;
  summary: string;
  Icon: typeof Calculator;
  roles: UserRole[];
}

const ROADMAP_ITEMS: RoadmapItem[] = [
  {
    phase: 'Phase 3',
    title: 'GPA & Academic Analytics',
    summary: 'Semester and cumulative GPA calculations, trend comparisons, and weakness detection from verified grades.',
    Icon: Calculator,
    roles: ['admin', 'parent', 'student'],
  },
  {
    phase: 'Phase 3',
    title: 'Study Timer & Goals',
    summary: 'Focus session logging, daily and weekly study targets, course summaries, and streaks.',
    Icon: Clock,
    roles: ['admin', 'parent', 'student'],
  },
  {
    phase: 'Phase 4',
    title: 'Offline Sync Engine',
    summary: 'IndexedDB local storage, pending change queues, automatic reconnect sync, and conflict checks.',
    Icon: RefreshCw,
    roles: ['admin', 'parent', 'student'],
  },
  {
    phase: 'Phase 4',
    title: 'Adaptive Study Planner',
    summary: 'Daily energy and schedule check-ins with balanced study and recovery recommendations.',
    Icon: Compass,
    roles: ['admin', 'student'],
  },
  {
    phase: 'Phase 5',
    title: 'Academic Tool Centre',
    summary: 'Built-in calculators, revision tools, and sandboxed independently packaged HTML tools.',
    Icon: Wrench,
    roles: ['admin', 'student'],
  },
  {
    phase: 'Phase 6',
    title: 'AI Companions',
    summary: 'Permission-scoped student tutoring, quiz generation, and voice-enabled parent explanations.',
    Icon: Sparkles,
    roles: ['admin', 'parent', 'student'],
  },
];

interface RoadmapSectionProps {
  role: UserRole;
}

export function RoadmapSection({ role }: RoadmapSectionProps) {
  const items = ROADMAP_ITEMS.filter((item) => item.roles.includes(role));

  return (
    <section aria-labelledby="roadmap-heading" className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2
          id="roadmap-heading"
          className="text-base font-semibold tracking-tight text-slate-900 dark:text-slate-100"
        >
          Upcoming Modules
        </h2>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Deferred beyond Phase 2 Results
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {items.map(({ phase, title, summary, Icon }) => (
          <article
            key={title}
            className="flex flex-col rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                <Icon className="h-5 w-5" aria-hidden="true" />
              </div>
              <span className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                {phase} · Planned
              </span>
            </div>
            <h3 className="mt-4 text-sm font-semibold text-slate-900 dark:text-slate-100">
              {title}
            </h3>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
              {summary}
            </p>
          </article>
        ))}
      </div>
    </section>
  );
}
