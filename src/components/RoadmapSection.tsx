import { RefreshCw } from 'lucide-react';
import type { UserRole } from '../types';

interface RoadmapItem {
  title: string;
  summary: string;
  Icon: typeof RefreshCw;
  roles: UserRole[];
}

const ROADMAP_ITEMS: RoadmapItem[] = [
  {
    title: 'Offline Sync Engine',
    summary: 'IndexedDB local storage, pending change queues, automatic reconnect sync, and conflict checks.',
    Icon: RefreshCw,
    roles: ['admin', 'parent', 'student'],
  },
];

interface RoadmapSectionProps {
  role: UserRole;
}

export function RoadmapSection({ role }: RoadmapSectionProps) {
  const items = ROADMAP_ITEMS.filter((item) => item.roles.includes(role));
  if (items.length === 0) return null;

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
          Planned for a future update
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {items.map(({ title, summary, Icon }) => (
          <article
            key={title}
            className="flex flex-col rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                <Icon className="h-5 w-5" aria-hidden="true" />
              </div>
              <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                Planned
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
