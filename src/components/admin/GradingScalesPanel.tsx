import { AlertCircle, Plus, Save, SlidersHorizontal } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import type {
  AppSettings,
  GradingScale,
  GradingScaleType,
  RetakePolicy,
  StudentScaleAssignment,
} from '../../types';

function defaultEarnsCredit(grade: string, existing: Record<string, boolean>): boolean {
  const key = grade.trim().toUpperCase();
  if (key in existing) return Boolean(existing[key]);
  if (key === 'F' || key === 'D' || key === 'D+' || key === 'FAIL' || key === 'ABS') {
    return false;
  }
  return true;
}

export function GradingScalesPanel() {
  const [scales, setScales] = useState<GradingScale[]>([]);
  const [assignments, setAssignments] = useState<StudentScaleAssignment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Academic & GPA Settings
  const [retakePolicy, setRetakePolicy] = useState<RetakePolicy>('all_attempts');
  const [weakThreshold, setWeakThreshold] = useState('50');
  const [maxWeeklyHours, setMaxWeeklyHours] = useState('21');
  const [savingSettings, setSavingSettings] = useState(false);

  // Per-scale earns-credit draft maps
  const [creditDrafts, setCreditDrafts] = useState<Record<string, Record<string, boolean>>>({});
  const [savingScaleId, setSavingScaleId] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [scaleType, setScaleType] = useState<GradingScaleType>('numeric');
  const [maxScore, setMaxScore] = useState('20');
  const [letterGradesText, setLetterGradesText] = useState('A+, A, A-, B+, B, B-, C+, C, D, F');
  const [gradePointsText, setGradePointsText] = useState('');
  const [description, setDescription] = useState('');
  const [creating, setCreating] = useState(false);

  const [assigningId, setAssigningId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [scalesRes, assignRes, settingsRes] = await Promise.all([
        apiRequest<{ scales: GradingScale[] }>('/api/admin/grading-scales'),
        apiRequest<{ assignments: StudentScaleAssignment[] }>('/api/admin/student-scales'),
        apiRequest<{ settings: AppSettings }>('/api/admin/settings'),
      ]);
      setScales(scalesRes.scales);
      setAssignments(assignRes.assignments);
      setRetakePolicy(settingsRes.settings.retakePolicy);
      setWeakThreshold(String(settingsRes.settings.weakCourseThreshold));
      setMaxWeeklyHours(String(settingsRes.settings.maxWeeklyStudyHours ?? 21));

      const drafts: Record<string, Record<string, boolean>> = {};
      for (const s of scalesRes.scales) {
        if (s.scaleType === 'letter') {
          const map: Record<string, boolean> = {};
          const keys = s.letterGrades.length > 0 ? s.letterGrades : Object.keys(s.gradePoints ?? {});
          for (const g of keys) {
            map[g.toUpperCase()] = defaultEarnsCredit(g, s.gradeEarnsCredit ?? {});
          }
          drafts[s.id] = map;
        }
      }
      setCreditDrafts(drafts);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load grading scales.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSaveSettings = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const threshold = Number(weakThreshold);
    const weeklyCap = Number(maxWeeklyHours);
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) {
      setError('Default weak course threshold must be between 0 and 100.');
      return;
    }
    if (!Number.isFinite(weeklyCap) || weeklyCap < 1 || weeklyCap > 84) {
      setError('Max suggested weekly study hours must be between 1 and 84.');
      return;
    }
    setSavingSettings(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ settings: AppSettings }>('/api/admin/settings', {
        method: 'PUT',
        body: JSON.stringify({
          retakePolicy,
          weakCourseThreshold: threshold,
          maxWeeklyStudyHours: weeklyCap,
        }),
      });
      setRetakePolicy(res.settings.retakePolicy);
      setWeakThreshold(String(res.settings.weakCourseThreshold));
      setMaxWeeklyHours(String(res.settings.maxWeeklyStudyHours));
      setFeedback('Saved academic & study policy settings.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save academic settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleToggleGradeCredit = (scaleId: string, grade: string) => {
    const key = grade.toUpperCase();
    setCreditDrafts((prev) => {
      const current = prev[scaleId] ?? {};
      return {
        ...prev,
        [scaleId]: {
          ...current,
          [key]: !current[key],
        },
      };
    });
  };

  const handleSaveCreditRules = async (scale: GradingScale) => {
    setSavingScaleId(scale.id);
    setError(null);
    setFeedback(null);
    try {
      const gradeEarnsCredit = creditDrafts[scale.id] ?? scale.gradeEarnsCredit ?? {};
      await apiRequest<{ scale: GradingScale }>(`/api/admin/grading-scales/${scale.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: scale.name,
          scaleType: scale.scaleType,
          maxScore: scale.maxScore,
          letterGrades: scale.letterGrades,
          gradePoints: scale.gradePoints ?? {},
          gradeEarnsCredit,
          description: scale.description,
        }),
      });
      setFeedback(`Updated credit-earning rules for "${scale.name}".`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update credit-earning rules.');
    } finally {
      setSavingScaleId(null);
    }
  };

  const handleCreateScale = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setFeedback(null);
    setCreating(true);
    try {
      const letterGrades =
        scaleType === 'letter'
          ? letterGradesText
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : [];
      const gradePoints: Record<string, number> = {};
      const gradeEarnsCredit: Record<string, boolean> = {};
      if (scaleType === 'letter') {
        if (gradePointsText.trim()) {
          const entries = gradePointsText
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          for (const entry of entries) {
            const [rawKey, rawVal] = entry.split('=').map((p) => p.trim());
            const num = Number(rawVal);
            if (!rawKey || !Number.isFinite(num) || num < 0 || num > 10) {
              setError(`Invalid grade point entry "${entry}". Use format like A=4, B+=3.5, F=0.`);
              setCreating(false);
              return;
            }
            gradePoints[rawKey.toUpperCase()] = num;
          }
        }
        for (const g of letterGrades) {
          gradeEarnsCredit[g.toUpperCase()] = defaultEarnsCredit(g, {});
        }
      }
      const res = await apiRequest<{ scale: GradingScale }>('/api/admin/grading-scales', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          scaleType,
          maxScore: scaleType === 'numeric' ? Number(maxScore) : null,
          letterGrades,
          gradePoints,
          gradeEarnsCredit,
          description: description.trim() || null,
        }),
      });
      setName('');
      setGradePointsText('');
      setDescription('');
      setFeedback(`Created grading scale "${res.scale.name}".`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create grading scale.');
    } finally {
      setCreating(false);
    }
  };

  const handleAssignScale = async (studentId: string, gradingScaleId: string) => {
    if (!gradingScaleId) return;
    setAssigningId(studentId);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ scale: GradingScale }>(
        `/api/admin/students/${studentId}/grading-scale`,
        {
          method: 'PUT',
          body: JSON.stringify({ gradingScaleId }),
        },
      );
      setFeedback(`Assigned "${res.scale.name}".`);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not assign grading scale.');
    } finally {
      setAssigningId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
          Grading Scales &amp; GPA Settings
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Configure numeric or letter grading scales, per-grade credit rules, retake policy, and student assignments.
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

      {/* Academic & GPA Settings */}
      <form
        onSubmit={(e) => void handleSaveSettings(e)}
        className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Academic &amp; GPA Policy
          </h2>
        </div>
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <label
              htmlFor="retake-policy"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Retake counting policy
            </label>
            <select
              id="retake-policy"
              value={retakePolicy}
              onChange={(e) => setRetakePolicy(e.target.value as RetakePolicy)}
              className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <option value="all_attempts">All attempts (default)</option>
              <option value="latest_attempt">Latest attempt only</option>
            </select>
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              Controls whether repeated courses include every attempt or only the most recent attempt in cumulative GPA.
            </p>
          </div>
          <div>
            <label
              htmlFor="default-weak-threshold"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Default weak-course threshold (%)
            </label>
            <input
              id="default-weak-threshold"
              type="number"
              min="0"
              max="100"
              step="1"
              required
              value={weakThreshold}
              onChange={(e) => setWeakThreshold(e.target.value)}
              className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 tabular-nums dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              Courses failing to earn credit or scoring below this percentage appear under Weak Courses.
            </p>
          </div>
          <div>
            <label
              htmlFor="max-weekly-study-hours"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Max suggested hours / week
            </label>
            <input
              id="max-weekly-study-hours"
              type="number"
              min="1"
              max="84"
              step="0.5"
              required
              value={maxWeeklyHours}
              onChange={(e) => setMaxWeeklyHours(e.target.value)}
              className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 tabular-nums dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              Caps total suggested study hours per week (default 21h); stronger courses are trimmed first.
            </p>
          </div>
        </div>
        <button
          type="submit"
          disabled={savingSettings}
          className="mt-4 inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[#0F2942] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#173a5d] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950"
        >
          <Save className="h-4 w-4" aria-hidden="true" />
          {savingSettings ? 'Saving...' : 'Save policy'}
        </button>
      </form>

      {/* Assign Scale per Student */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Student Scale Assignments
          </h2>
        </div>
        {loading ? (
          <div className="space-y-3 p-5">
            {[1, 2].map((n) => (
              <div key={n} className="h-14 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
            ))}
          </div>
        ) : assignments.length === 0 ? (
          <div className="p-6 text-sm text-slate-500 dark:text-slate-400">
            No student accounts exist yet. Create a student under Users first.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {assignments.map((a) => (
              <div
                key={a.studentId}
                className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {a.studentDisplayName}{' '}
                    <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                      @{a.studentUsername}
                    </span>
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Current: {a.gradingScaleName ?? 'Not assigned'}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <select
                    aria-label={`Grading scale for ${a.studentDisplayName}`}
                    value={a.gradingScaleId ?? ''}
                    disabled={assigningId === a.studentId}
                    onChange={(e) => void handleAssignScale(a.studentId, e.target.value)}
                    className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  >
                    <option value="">Select scale...</option>
                    {scales.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                  {assigningId === a.studentId && (
                    <Save className="h-4 w-4 text-slate-400" aria-hidden="true" />
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Create New Scale */}
      <form
        onSubmit={(e) => void handleCreateScale(e)}
        className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
      >
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Create grading scale
        </h2>
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="gs-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Scale name
            </label>
            <input
              id="gs-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Scale /10"
              className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>
          <div>
            <label htmlFor="gs-type" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Type
            </label>
            <select
              id="gs-type"
              value={scaleType}
              onChange={(e) => setScaleType(e.target.value as GradingScaleType)}
              className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              <option value="numeric">Numeric (e.g. /20, /100)</option>
              <option value="letter">Letter grades (e.g. A–F)</option>
            </select>
          </div>
          {scaleType === 'numeric' ? (
            <div>
              <label htmlFor="gs-max" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Maximum score
              </label>
              <input
                id="gs-max"
                type="number"
                step="0.5"
                min="1"
                required
                value={maxScore}
                onChange={(e) => setMaxScore(e.target.value)}
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 tabular-nums dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
          ) : (
            <>
              <div className="sm:col-span-2">
                <label htmlFor="gs-letters" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Allowed letter grades (comma separated)
                </label>
                <input
                  id="gs-letters"
                  type="text"
                  required
                  value={letterGradesText}
                  onChange={(e) => setLetterGradesText(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="gs-points" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Grade points for GPA check (optional, e.g. A=4, B+=3.5, B=3, F=0)
                </label>
                <input
                  id="gs-points"
                  type="text"
                  value={gradePointsText}
                  onChange={(e) => setGradePointsText(e.target.value)}
                  placeholder="A=4, B+=3.5, B=3, C+=2.5, C=2, D+=1.5, D=1, F=0"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
            </>
          )}
          <div>
            <label htmlFor="gs-desc" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Description (optional)
            </label>
            <input
              id="gs-desc"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Short note"
              className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>
        </div>
        <button
          type="submit"
          disabled={creating}
          className="mt-4 inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[#0F2942] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#173a5d] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          {creating ? 'Creating...' : 'Create scale'}
        </button>
      </form>

      {/* Existing Scales & Per-Grade Earns Credit Toggles */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="border-b border-slate-100 px-5 py-4 dark:border-slate-800">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Available Scales ({scales.length})
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Toggle which letter grades earn credit (for example, D+ on UB /4.0).
          </p>
        </div>
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {scales.map((s) => {
            const gradesList =
              s.scaleType === 'letter'
                ? s.letterGrades.length > 0
                  ? s.letterGrades
                  : Object.keys(s.gradePoints ?? {})
                : [];
            const draft = creditDrafts[s.id] ?? s.gradeEarnsCredit ?? {};

            return (
              <div key={s.id} className="space-y-3 px-5 py-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {s.name}
                  </span>
                  <span className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                    {s.scaleType === 'numeric'
                      ? `Numeric · 0–${s.maxScore}`
                      : `Letter · ${gradesList.join(', ')}`}
                  </span>
                </div>
                {s.description && (
                  <p className="text-xs text-slate-500 dark:text-slate-400">{s.description}</p>
                )}
                {Object.keys(s.gradePoints ?? {}).length > 0 && (
                  <p className="font-mono text-[11px] text-slate-600 tabular-nums dark:text-slate-400">
                    Points:{' '}
                    {Object.entries(s.gradePoints)
                      .map(([g, p]) => `${g}=${p}`)
                      .join(', ')}
                  </p>
                )}
                {s.scaleType === 'letter' && gradesList.length > 0 && (
                  <div className="space-y-2.5 pt-1">
                    <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
                      Earns credit:
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {gradesList.map((grade) => {
                        const key = grade.toUpperCase();
                        const earns = Boolean(draft[key]);
                        return (
                          <button
                            key={key}
                            type="button"
                            aria-pressed={earns}
                            onClick={() => handleToggleGradeCredit(s.id, key)}
                            className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3 font-mono text-xs font-semibold transition-colors ${
                              earns
                                ? 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
                                : 'border-slate-300 bg-slate-50 text-slate-500 line-through dark:border-slate-700 dark:bg-slate-950 dark:text-slate-400'
                            }`}
                          >
                            {key}
                            <span className="font-sans font-normal no-underline">
                              {earns ? 'Credit' : 'No credit'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    <button
                      type="button"
                      disabled={savingScaleId === s.id}
                      onClick={() => void handleSaveCreditRules(s)}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 px-3.5 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      <Save className="h-3.5 w-3.5" aria-hidden="true" />
                      {savingScaleId === s.id ? 'Saving...' : 'Save credit rules'}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
