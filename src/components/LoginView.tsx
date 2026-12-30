import { Eye, EyeOff, Lock, ShieldCheck, AlertCircle, ServerOff, Server } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { ApiError } from '../lib/api';
import type { ThemeMode } from '../types';
import { PWAInstallButton } from './PWAInstallButton';
import { ThemeToggle } from './ThemeToggle';

interface LoginViewProps {
  onLogin: (username: string, password: string) => Promise<void>;
  backendUnavailable: boolean;
  backendNotice: string | null;
  themeMode: ThemeMode;
  onThemeChange: (mode: ThemeMode) => void;
  serverUrl?: string | null;
  onChangeServer?: () => void;
}

export function LoginView({
  onLogin,
  backendUnavailable,
  backendNotice,
  themeMode,
  onThemeChange,
  serverUrl,
  onChangeServer,
}: LoginViewProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    const cleanUser = username.trim();
    if (!cleanUser || !password) {
      setError('Enter both your username and password.');
      return;
    }

    setSubmitting(true);
    try {
      await onLogin(cleanUser, password);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Unable to sign in. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-dvh flex-col bg-slate-50 text-slate-900 dark:bg-[#0B1220] dark:text-slate-100">
      <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-4 border-b border-slate-200 bg-white/90 px-4 backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/90 sm:px-6">
        <span className="text-base font-bold tracking-tight text-[#0F2942] whitespace-nowrap shrink-0 dark:text-slate-100">
          FAMS
        </span>
        <div className="flex items-center gap-2 shrink-0">
          <PWAInstallButton variant="header" />
          <ThemeToggle mode={themeMode} onChange={onThemeChange} compact />
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-5xl flex-1 items-center px-4 py-10 sm:px-6 lg:py-16">
        <div className="grid w-full grid-cols-1 items-stretch gap-8 lg:grid-cols-12">
          <section className="flex flex-col justify-center space-y-5 lg:col-span-6 lg:pr-8">
            <div className="inline-flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-400">
              <ShieldCheck className="h-4 w-4 text-[#0F2942] dark:text-blue-400" aria-hidden="true" />
              <span>Phase 1 Foundation · Self-Hosted Home LAN</span>
            </div>
            <h1 className="max-w-xl text-3xl font-bold tracking-tight text-slate-900 [text-wrap:balance] dark:text-slate-100 sm:text-4xl">
              Family Academic Management System
            </h1>
            <p className="max-w-lg text-base leading-relaxed text-slate-600 dark:text-slate-400">
              Private household workspace hosted directly over HTTPS on your Linux home server. Accounts are created by the family administrator with no public sign-up.
            </p>
            <div className="grid grid-cols-1 gap-3 border-t border-slate-200 pt-5 text-sm text-slate-600 dark:border-slate-800 dark:text-slate-400 sm:grid-cols-2">
              <div>
                <p className="font-semibold text-slate-900 dark:text-slate-100">Strict Access Control</p>
                <p className="mt-0.5 text-xs leading-relaxed">
                  Students view only their own profile; parents view linked students only.
                </p>
              </div>
              <div>
                <p className="font-semibold text-slate-900 dark:text-slate-100">Zero Cloud Dependencies</p>
                <p className="mt-0.5 text-xs leading-relaxed">
                  PostgreSQL sessions, local fonts, and installable PWA assets served on your LAN.
                </p>
              </div>
            </div>
          </section>

          <section className="lg:col-span-6">
            <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900 sm:p-8">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#0F2942] text-white dark:bg-blue-500 dark:text-slate-950">
                  <Lock className="h-5 w-5" aria-hidden="true" />
                </div>
                <div>
                  <h2 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                    Sign in
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Use your family username and password
                  </p>
                </div>
              </div>

              {backendUnavailable && (
                <div
                  role="status"
                  className="mt-5 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs leading-relaxed text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/50 dark:text-amber-200"
                >
                  <ServerOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <div>
                    <p className="font-semibold">Backend server not detected</p>
                    <p className="mt-0.5">
                      {backendNotice ??
                        'Start the Docker Compose stack (app + PostgreSQL) with HTTPS certificates to sign in.'}
                    </p>
                  </div>
                </div>
              )}

              {error && (
                <div
                  role="alert"
                  className="mt-5 flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}

              <form onSubmit={(e) => void handleSubmit(e)} className="mt-6 space-y-4" noValidate>
                <div>
                  <label
                    htmlFor="login-username"
                    className="block text-sm font-medium text-slate-700 dark:text-slate-300"
                  >
                    Username
                  </label>
                  <input
                    id="login-username"
                    name="username"
                    type="text"
                    autoComplete="username"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    required
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="e.g. admin"
                    className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0F2942] focus:outline-2 focus:outline-offset-0 focus:outline-[#0F2942]/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-400 dark:focus:outline-blue-400/20"
                  />
                </div>

                <div>
                  <label
                    htmlFor="login-password"
                    className="block text-sm font-medium text-slate-700 dark:text-slate-300"
                  >
                    Password
                  </label>
                  <div className="relative mt-1.5">
                    <input
                      id="login-password"
                      name="password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter your password"
                      className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white pl-3.5 pr-12 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0F2942] focus:outline-2 focus:outline-offset-0 focus:outline-[#0F2942]/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-400 dark:focus:outline-blue-400/20"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-1 top-1/2 inline-flex min-h-[40px] min-w-[40px] -translate-y-1/2 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                    >
                      {showPassword ? (
                        <EyeOff className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="mt-2 inline-flex min-h-[48px] w-full items-center justify-center rounded-xl bg-[#0F2942] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#173a5d] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F2942] disabled:cursor-not-allowed disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400 dark:focus-visible:outline-blue-400"
                >
                  {submitting ? 'Signing in...' : 'Sign in'}
                </button>
              </form>

              <p className="mt-5 text-center text-xs text-slate-500 dark:text-slate-400">
                Forgot your password? Ask the family administrator to issue a temporary reset password.
              </p>

              {onChangeServer && (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-4 text-xs dark:border-slate-800">
                  <span className="inline-flex min-w-0 items-center gap-1.5 text-slate-500 dark:text-slate-400">
                    <Server className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate font-mono">{serverUrl || 'Not configured'}</span>
                  </span>
                  <button
                    type="button"
                    onClick={onChangeServer}
                    className="shrink-0 font-semibold text-[#0F2942] hover:underline dark:text-blue-400"
                  >
                    Change server
                  </button>
                </div>
              )}
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
