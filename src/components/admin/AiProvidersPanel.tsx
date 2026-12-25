import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Eye,
  KeyRound,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import { formatTimestamp } from '../../lib/format';
import type {
  AiProviderAdminDTO,
  AiProviderPreset,
  AiProviderType,
  AiSettingsDTO,
} from '../../types';

interface ProvidersResponse {
  providers: AiProviderAdminDTO[];
  settings: AiSettingsDTO;
  presets: AiProviderPreset[];
}

export function AiProvidersPanel() {
  const [providers, setProviders] = useState<AiProviderAdminDTO[]>([]);
  const [settings, setSettings] = useState<AiSettingsDTO | null>(null);
  const [presets, setPresets] = useState<AiProviderPreset[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Add form state
  const [name, setName] = useState('');
  const [providerType, setProviderType] = useState<AiProviderType>('groq');
  const [model, setModel] = useState('llama-3.3-70b-versatile');
  const [apiKey, setApiKey] = useState('');
  const [priority, setPriority] = useState('100');
  const [supportsVision, setSupportsVision] = useState(false);
  const [savingNew, setSavingNew] = useState(false);

  // Settings state
  const [dailyLimitInput, setDailyLimitInput] = useState('30');
  const [savingSettings, setSavingSettings] = useState(false);

  // Action states
  const [testingId, setTestingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editingModelId, setEditingModelId] = useState<string | null>(null);
  const [editingModelValue, setEditingModelValue] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<ProvidersResponse>('/api/admin/ai/providers');
      setProviders(data.providers);
      setSettings(data.settings);
      setPresets(data.presets);
      setDailyLimitInput(String(data.settings.dailyMessageLimit));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load AI providers.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handlePresetChange = (nextType: AiProviderType) => {
    setProviderType(nextType);
    const preset = presets.find((p) => p.type === nextType);
    if (preset) {
      setModel(preset.defaultModel);
      setSupportsVision(preset.defaultVision);
    }
  };

  const handleAddProvider = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setFeedback(null);
    setSavingNew(true);
    try {
      await apiRequest('/api/admin/ai/providers', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          providerType,
          model: model.trim(),
          apiKey: apiKey.trim(),
          priority: Number(priority) || 100,
          supportsVision,
          isEnabled: true,
        }),
      });
      setName('');
      setApiKey('');
      setPriority('100');
      setFeedback('Provider saved securely. Only the last 4 characters of the key are shown.');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not add provider.');
    } finally {
      setSavingNew(false);
    }
  };

  const handleSaveSettings = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setFeedback(null);
    setSavingSettings(true);
    try {
      const parsed = Math.max(1, Math.min(500, Number.parseInt(dailyLimitInput, 10) || 30));
      const res = await apiRequest<{ settings: AiSettingsDTO }>('/api/admin/ai/settings', {
        method: 'PUT',
        body: JSON.stringify({ dailyMessageLimit: parsed }),
      });
      setSettings(res.settings);
      setDailyLimitInput(String(res.settings.dailyMessageLimit));
      setFeedback(`Daily AI limit updated to ${res.settings.dailyMessageLimit} messages per user.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save AI settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleToggleEnabled = async (provider: AiProviderAdminDTO) => {
    setBusyId(provider.id);
    setError(null);
    setFeedback(null);
    try {
      if (provider.source === 'env') {
        await apiRequest('/api/admin/ai/settings', {
          method: 'PUT',
          body: JSON.stringify({ envGeminiEnabled: !provider.isEnabled }),
        });
      } else {
        await apiRequest(`/api/admin/ai/providers/${provider.id}`, {
          method: 'PUT',
          body: JSON.stringify({ isEnabled: !provider.isEnabled }),
        });
      }
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not toggle provider.');
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleVision = async (provider: AiProviderAdminDTO) => {
    if (provider.source === 'env') return;
    setBusyId(provider.id);
    setError(null);
    try {
      await apiRequest(`/api/admin/ai/providers/${provider.id}`, {
        method: 'PUT',
        body: JSON.stringify({ supportsVision: !provider.supportsVision }),
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update vision setting.');
    } finally {
      setBusyId(null);
    }
  };

  const handleAdjustPriority = async (provider: AiProviderAdminDTO, delta: number) => {
    const nextPriority = Math.max(1, Math.min(9999, provider.priority + delta));
    setBusyId(provider.id);
    setError(null);
    try {
      if (provider.source === 'env') {
        await apiRequest('/api/admin/ai/settings', {
          method: 'PUT',
          body: JSON.stringify({ envGeminiPriority: nextPriority }),
        });
      } else {
        await apiRequest(`/api/admin/ai/providers/${provider.id}`, {
          method: 'PUT',
          body: JSON.stringify({ priority: nextPriority }),
        });
      }
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update priority.');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveModel = async (provider: AiProviderAdminDTO) => {
    const nextModel = editingModelValue.trim();
    if (!nextModel) return;
    setBusyId(provider.id);
    setError(null);
    try {
      if (provider.source === 'env') {
        await apiRequest('/api/admin/ai/settings', {
          method: 'PUT',
          body: JSON.stringify({ envGeminiModel: nextModel }),
        });
      } else {
        await apiRequest(`/api/admin/ai/providers/${provider.id}`, {
          method: 'PUT',
          body: JSON.stringify({ model: nextModel }),
        });
      }
      setEditingModelId(null);
      setFeedback(`Updated model for ${provider.name}.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update model.');
    } finally {
      setBusyId(null);
    }
  };

  const handleTest = async (provider: AiProviderAdminDTO) => {
    setTestingId(provider.id);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiRequest<{ ok: boolean; message: string }>(
        `/api/admin/ai/providers/${provider.id}/test`,
        { method: 'POST' },
      );
      if (res.ok) {
        setFeedback(`${provider.name}: ${res.message}`);
      } else {
        setError(`${provider.name} test failed: ${res.message}`);
      }
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Test request failed.');
    } finally {
      setTestingId(null);
    }
  };

  const handleDelete = async (providerId: string) => {
    setBusyId(providerId);
    setError(null);
    setFeedback(null);
    try {
      await apiRequest(`/api/admin/ai/providers/${providerId}`, { method: 'DELETE' });
      setConfirmDeleteId(null);
      setFeedback('Provider and encrypted key removed.');
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not remove provider.');
    } finally {
      setBusyId(null);
    }
  };

  const activePreset = presets.find((p) => p.type === providerType);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            AI Providers
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Manage encrypted keys, model names, priority fallback order, and daily per-user limits.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          disabled={loading}
          className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh
        </button>
      </div>

      {settings && !settings.encryptionConfigured && (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
        >
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
          <div>
            <p className="font-semibold">AI_SECRET_KEY is not configured</p>
            <p className="mt-0.5 text-xs">
              Set <code className="font-mono">AI_SECRET_KEY</code> in your server environment (for example{' '}
              <code className="font-mono">openssl rand -hex 32</code>) to add and encrypt provider keys in the database.
              Your <code className="font-mono">GEMINI_API_KEY</code> from <code className="font-mono">.env</code> still works without it.
            </p>
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200">
          {error}
        </div>
      )}
      {feedback && (
        <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
          {feedback}
        </div>
      )}

      {/* Daily limit setting */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <form onSubmit={handleSaveSettings} className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="flex-1">
            <label htmlFor="ai-daily-limit" className="block text-sm font-semibold text-slate-900 dark:text-slate-100">
              Daily AI limit per user
            </label>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Resets daily at midnight Africa/Douala. Result PDFs fall back to the local parser automatically when reached.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              id="ai-daily-limit"
              type="number"
              min={1}
              max={500}
              value={dailyLimitInput}
              onChange={(e) => setDailyLimitInput(e.target.value)}
              className="min-h-[42px] w-28 rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
            <button
              type="submit"
              disabled={savingSettings}
              className="min-h-[42px] rounded-xl bg-[#0F2942] px-4 text-sm font-semibold text-white hover:bg-[#163a5c] disabled:opacity-60 dark:bg-blue-600 dark:hover:bg-blue-500"
            >
              {savingSettings ? 'Saving...' : 'Save limit'}
            </button>
          </div>
        </form>
      </section>

      {/* Active providers list */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-4 flex items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Configured providers (priority order)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Lower priority numbers are tried first. On rate limits or errors, FAMS automatically tries the next enabled provider.
            </p>
          </div>
        </div>

        {loading ? (
          <p className="py-6 text-center text-sm text-slate-500">Loading providers...</p>
        ) : providers.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500 dark:border-slate-700">
            No AI providers configured yet. Add one below or set <code className="font-mono">GEMINI_API_KEY</code> in <code className="font-mono">.env</code>.
          </p>
        ) : (
          <div className="space-y-3">
            {providers.map((provider) => {
              const isBusy = busyId === provider.id || testingId === provider.id;
              return (
                <div
                  key={provider.id}
                  className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/60"
                >
                  <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex h-6 min-w-[2.25rem] items-center justify-center rounded-md bg-slate-200 px-1.5 font-mono text-xs font-semibold text-slate-800 dark:bg-slate-800 dark:text-slate-200">
                          #{provider.priority}
                        </span>
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          {provider.name}
                        </span>
                        <span className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                          {provider.providerType}
                        </span>
                        {provider.supportsVision && (
                          <span className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-800 dark:border-sky-900/60 dark:bg-sky-950/40 dark:text-sky-200">
                            <Eye className="h-3 w-3" aria-hidden="true" /> Vision
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1 font-mono text-xs text-slate-500 dark:text-slate-400">
                          <KeyRound className="h-3 w-3" aria-hidden="true" />
                          {provider.source === 'env' ? 'from .env' : `••••${provider.keyLast4}`}
                        </span>
                      </div>

                      {editingModelId === provider.id ? (
                        <div className="mt-1 flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            value={editingModelValue}
                            onChange={(e) => setEditingModelValue(e.target.value)}
                            className="min-h-[36px] w-64 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-mono dark:border-slate-700 dark:bg-slate-900"
                          />
                          <button
                            type="button"
                            onClick={() => void handleSaveModel(provider)}
                            disabled={isBusy}
                            className="min-h-[36px] rounded-lg bg-[#0F2942] px-3 text-xs font-semibold text-white dark:bg-blue-600"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingModelId(null)}
                            className="min-h-[36px] rounded-lg border border-slate-300 px-3 text-xs text-slate-600 dark:border-slate-700 dark:text-slate-300"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                          <span>
                            Model: <code className="font-mono text-slate-800 dark:text-slate-200">{provider.model}</code>
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingModelId(provider.id);
                              setEditingModelValue(provider.model);
                            }}
                            className="font-medium text-blue-700 hover:underline dark:text-blue-400"
                          >
                            Edit model
                          </button>
                        </div>
                      )}

                      {provider.lastTestStatus && (
                        <div className="flex items-center gap-1.5 text-xs">
                          {provider.lastTestStatus === 'ok' ? (
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                          ) : (
                            <XCircle className="h-3.5 w-3.5 text-red-600 dark:text-red-400" aria-hidden="true" />
                          )}
                          <span className={provider.lastTestStatus === 'ok' ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'}>
                            {provider.lastTestMessage}
                          </span>
                          {provider.lastTestedAt && (
                            <span className="text-slate-400">· {formatTimestamp(provider.lastTestedAt)}</span>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleAdjustPriority(provider, -10)}
                        title="Higher priority (tried earlier)"
                        aria-label={`Move ${provider.name} up in priority`}
                        className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      >
                        <ArrowUp className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleAdjustPriority(provider, 10)}
                        title="Lower priority (tried later)"
                        aria-label={`Move ${provider.name} down in priority`}
                        className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      >
                        <ArrowDown className="h-4 w-4" aria-hidden="true" />
                      </button>
                      {provider.source === 'db' && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleToggleVision(provider)}
                          className={`min-h-[38px] rounded-lg border px-2.5 text-xs font-medium ${
                            provider.supportsVision
                              ? 'border-sky-300 bg-sky-50 text-sky-900 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-200'
                              : 'border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400'
                          }`}
                        >
                          Vision {provider.supportsVision ? 'On' : 'Off'}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleToggleEnabled(provider)}
                        className={`min-h-[38px] rounded-lg border px-3 text-xs font-semibold ${
                          provider.isEnabled
                            ? 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200'
                            : 'border-slate-300 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                        }`}
                      >
                        {provider.isEnabled ? 'Enabled' : 'Disabled'}
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleTest(provider)}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 text-xs font-semibold text-indigo-800 hover:bg-indigo-100 disabled:opacity-60 dark:border-indigo-900/60 dark:bg-indigo-950/40 dark:text-indigo-200"
                      >
                        <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                        {testingId === provider.id ? 'Testing...' : 'Test'}
                      </button>
                      {provider.source === 'db' && (
                        confirmDeleteId === provider.id ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDelete(provider.id)}
                              className="min-h-[38px] rounded-lg bg-red-700 px-3 text-xs font-semibold text-white hover:bg-red-800"
                            >
                              Confirm remove
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="min-h-[38px] rounded-lg border border-slate-300 px-2.5 text-xs text-slate-600 dark:border-slate-700 dark:text-slate-300"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteId(provider.id)}
                            aria-label={`Remove ${provider.name}`}
                            className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg border border-red-200 bg-white text-red-700 hover:bg-red-50 dark:border-red-900/60 dark:bg-slate-900 dark:text-red-400"
                          >
                            <Trash2 className="h-4 w-4" aria-hidden="true" />
                          </button>
                        )
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Add new provider (built-in presets only, no custom URLs) */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-4 flex items-center gap-2">
          <Plus className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Add AI provider
          </h2>
        </div>

        <form onSubmit={handleAddProvider} className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="ai-preset" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Provider preset (no custom URLs)
            </label>
            <select
              id="ai-preset"
              value={providerType}
              onChange={(e) => handlePresetChange(e.target.value as AiProviderType)}
              className="mt-1 min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            >
              {presets.map((p) => (
                <option key={p.type} value={p.type}>
                  {p.label}
                </option>
              ))}
            </select>
            {activePreset && (
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                {activePreset.notes}
              </p>
            )}
          </div>

          <div>
            <label htmlFor="ai-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Display label
            </label>
            <input
              id="ai-name"
              type="text"
              required
              placeholder="e.g. Groq Fast Backup"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1 min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div>
            <label htmlFor="ai-model" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Model name
            </label>
            <input
              id="ai-model"
              type="text"
              required
              value={model}
              onChange={(e) => setModel(e.target.value)}
              className="mt-1 min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div>
            <label htmlFor="ai-priority" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Priority (lower tries first)
            </label>
            <input
              id="ai-priority"
              type="number"
              min={1}
              max={9999}
              required
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
              className="mt-1 min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div className="md:col-span-2">
            <label htmlFor="ai-key" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              API key (encrypted with AES-256-GCM before saving)
            </label>
            <input
              id="ai-key"
              type="password"
              autoComplete="off"
              required
              placeholder="Paste provider API key"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              className="mt-1 min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 font-mono text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 md:col-span-2">
            <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={supportsVision}
                onChange={(e) => setSupportsVision(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300"
              />
              Supports vision (homework photos)
            </label>
            <button
              type="submit"
              disabled={savingNew || !settings?.encryptionConfigured}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#0F2942] px-5 text-sm font-semibold text-white hover:bg-[#163a5c] disabled:opacity-50 dark:bg-blue-600 dark:hover:bg-blue-500"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              {savingNew ? 'Encrypting & saving...' : 'Save provider'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
