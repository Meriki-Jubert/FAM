import { AlertCircle, CheckCircle2, Lock, Server, ShieldAlert, X } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { setServerUrl, testServerConnection } from '../lib/platform';
import type { ThemeMode } from '../types';
import { ThemeToggle } from './ThemeToggle';

interface ServerSetupViewProps {
  initialUrl?: string | null;
  onConnected: (serverUrl: string) => void;
  onCancel?: () => void;
  themeMode: ThemeMode;
  onThemeChange: (mode: ThemeMode) => void;
}

export function ServerSetupView({
  initialUrl,
  onConnected,
  onCancel,
  themeMode,
  onThemeChange,
}: ServerSetupViewProps) {
  const [urlInput, setUrlInput] = useState(initialUrl ?? '');
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tlsHint, setTlsHint] = useState(false);
  const [verifiedUrl, setVerifiedUrl] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setTlsHint(false);
    setVerifiedUrl(null);
    setTesting(true);

    try {
      const result = await testServerConnection(urlInput);
      if (!result.ok || !result.normalizedUrl) {
        setError(result.error ?? 'Could not connect to the FAMS server.');
        setTlsHint(Boolean(result.likelyTlsIssue));
        return;
      }

      const saved = await setServerUrl(result.normalizedUrl);
      setVerifiedUrl(saved);
      onConnected(saved);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save server address.');
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="flex min-h-dvh flex-col bg-slate-50 text-slate-900 dark:bg-[#0B1220] dark:text-slate-100">
      <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-4 border-b border-slate-200 bg-white/90 px-4 pt-safe backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/90 sm:px-6">
        <span className="text-base font-bold tracking-tight text-[#0F2942] whitespace-nowrap shrink-0 dark:text-slate-100">
          FAMS
        </span>
        <div className="flex items-center gap-2">
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              aria-label="Cancel server setup"
              className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          )}
          <ThemeToggle mode={themeMode} onChange={onThemeChange} compact />
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-lg flex-1 items-center px-4 py-8 pb-safe sm:px-6">
        <section className="w-full rounded-2xl border border-slate-200 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900 sm:p-8">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#0F2942] text-white dark:bg-blue-500 dark:text-slate-950">
              <Server className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                Connect to FAMS
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Enter your household server HTTPS address
              </p>
            </div>
          </div>

          <p className="mt-4 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
            This Android app connects directly to your self-hosted FAMS server over HTTPS. You can change this address anytime from sign-in or Account settings.
          </p>

          {error && (
            <div
              role="alert"
              className="mt-5 flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {tlsHint && (
            <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs leading-relaxed text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
              <p className="flex items-center gap-1.5 font-semibold">
                <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
                Using a self-signed home LAN certificate?
              </p>
              <ol className="mt-2 list-decimal space-y-1 pl-4">
                <li>Copy your FAMS root CA certificate to this phone.</li>
                <li>Open Android Settings → Security → Encryption &amp; credentials → Install a certificate → CA certificate.</li>
                <li>Return here and tap Test &amp; Connect again.</li>
              </ol>
            </div>
          )}

          {verifiedUrl && (
            <div
              role="status"
              className="mt-4 flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="truncate font-mono text-xs">Connected to {verifiedUrl}</span>
            </div>
          )}

          <form onSubmit={(e) => void handleSubmit(e)} className="mt-6 space-y-4" noValidate>
            <div>
              <label
                htmlFor="fams-server-url"
                className="block text-sm font-medium text-slate-700 dark:text-slate-300"
              >
                Server HTTPS address
              </label>
              <input
                id="fams-server-url"
                name="serverUrl"
                type="url"
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                required
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="https://192.168.1.60:8443"
                className="mt-1.5 min-h-[48px] w-full rounded-xl border border-slate-300 bg-white px-3.5 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0F2942] focus:outline-2 focus:outline-offset-0 focus:outline-[#0F2942]/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-400 dark:focus:outline-blue-400/20"
              />
              <p className="mt-1.5 flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                Only encrypted https:// addresses are accepted.
              </p>
            </div>

            <button
              type="submit"
              disabled={testing}
              className="inline-flex min-h-[48px] w-full items-center justify-center rounded-xl bg-[#0F2942] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#173a5d] disabled:cursor-not-allowed disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
            >
              {testing ? 'Checking connection...' : 'Test & Connect'}
            </button>
          </form>
        </section>
      </main>
    </div>
  );
}
