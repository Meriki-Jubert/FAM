import { AlertCircle, KeyRound, Plus, Search, UserCheck, UserX, X } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiError, apiRequest } from '../../lib/api';
import { formatRoleLabel, formatTimestamp } from '../../lib/format';
import type { User, UserRole } from '../../types';

interface UsersPanelProps {
  currentUser: User;
  onDataChanged: () => void;
}

export function UsersPanel({ currentUser, onDataChanged }: UsersPanelProps) {
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | UserRole>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'disabled'>('all');

  const [showCreate, setShowCreate] = useState(false);
  const [createUsername, setCreateUsername] = useState('');
  const [createDisplayName, setCreateDisplayName] = useState('');
  const [createRole, setCreateRole] = useState<UserRole>('student');
  const [createPassword, setCreatePassword] = useState('');
  const [createForceChange, setCreateForceChange] = useState(true);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createSubmitting, setCreateSubmitting] = useState(false);

  const [resetTarget, setResetTarget] = useState<User | null>(null);
  const [tempPassword, setTempPassword] = useState('');
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetSubmitting, setResetSubmitting] = useState(false);

  const [statusTarget, setStatusTarget] = useState<User | null>(null);
  const [statusSubmitting, setStatusSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (roleFilter !== 'all') params.set('role', roleFilter);
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (search.trim()) params.set('search', search.trim());
      const query = params.toString();
      const res = await apiRequest<{ users: User[] }>(
        query ? `/api/admin/users?${query}` : '/api/admin/users',
      );
      setUsers(res.users);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load users.');
    } finally {
      setLoading(false);
    }
  }, [roleFilter, statusFilter, search]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadUsers();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadUsers]);

  const handleCreateUser = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setCreateError(null);
    setFeedback(null);
    setCreateSubmitting(true);
    try {
      const res = await apiRequest<{ user: User }>('/api/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          username: createUsername,
          displayName: createDisplayName,
          role: createRole,
          password: createPassword,
          mustChangePassword: createForceChange,
        }),
      });
      setShowCreate(false);
      setCreateUsername('');
      setCreateDisplayName('');
      setCreatePassword('');
      setCreateRole('student');
      setCreateForceChange(true);
      setFeedback(`Created account @${res.user.username}.`);
      await loadUsers();
      onDataChanged();
    } catch (err) {
      setCreateError(err instanceof ApiError ? err.message : 'Could not create user.');
    } finally {
      setCreateSubmitting(false);
    }
  };

  const handleResetPassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!resetTarget) return;
    setResetError(null);
    setFeedback(null);
    setResetSubmitting(true);
    try {
      const res = await apiRequest<{ user: User; revokedSessions: number }>(
        `/api/admin/users/${resetTarget.id}/reset-password`,
        {
          method: 'POST',
          body: JSON.stringify({ temporaryPassword: tempPassword }),
        },
      );
      setResetTarget(null);
      setTempPassword('');
      setFeedback(
        `Temporary password set for @${res.user.username}. They must change it on next sign-in (${res.revokedSessions} session(s) signed out).`,
      );
      await loadUsers();
      onDataChanged();
    } catch (err) {
      setResetError(err instanceof ApiError ? err.message : 'Could not reset password.');
    } finally {
      setResetSubmitting(false);
    }
  };

  const handleConfirmToggleStatus = async () => {
    if (!statusTarget) return;
    setStatusSubmitting(true);
    setError(null);
    setFeedback(null);
    const nextActive = !statusTarget.isActive;
    try {
      const res = await apiRequest<{ user: User; revokedSessions: number }>(
        `/api/admin/users/${statusTarget.id}/status`,
        {
          method: 'PATCH',
          body: JSON.stringify({ isActive: nextActive }),
        },
      );
      setStatusTarget(null);
      setFeedback(
        nextActive
          ? `Reactivated @${res.user.username}.`
          : `Disabled @${res.user.username} and signed out ${res.revokedSessions} active session(s).`,
      );
      await loadUsers();
      onDataChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update user status.');
      setStatusTarget(null);
    } finally {
      setStatusSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
            Users
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Create accounts, reset temporary passwords, and disable or reactivate access.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setCreateError(null);
            setShowCreate(true);
          }}
          className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[#0F2942] px-4 text-sm font-medium text-white whitespace-nowrap shrink-0 transition-colors hover:bg-[#173a5d] dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          New user
        </button>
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

      <div className="flex flex-col gap-3 sm:flex-row">
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by username or name"
            aria-label="Search users"
            className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-white pl-10 pr-4 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0F2942] focus:outline-2 focus:outline-offset-0 focus:outline-[#0F2942]/20 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-blue-400"
          />
        </div>
        <select
          aria-label="Filter by role"
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value as 'all' | UserRole)}
          className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-900 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
        >
          <option value="all">All roles</option>
          <option value="admin">Administrators</option>
          <option value="parent">Parents</option>
          <option value="student">Students</option>
        </select>
        <select
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'disabled')}
          className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-900 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-100"
        >
          <option value="all">All statuses</option>
          <option value="active">Active</option>
          <option value="disabled">Disabled</option>
        </select>
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        {loading ? (
          <div className="space-y-3 p-5">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-14 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
            ))}
          </div>
        ) : users.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            No user accounts match the current filters.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {users.map((u) => {
              const isSelf = u.id === currentUser.id;
              return (
                <div
                  key={u.id}
                  className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:px-5"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {u.displayName}
                      </span>
                      <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                        @{u.username}
                      </span>
                      {isSelf && (
                        <span className="text-xs text-slate-500 dark:text-slate-400">· You</span>
                      )}
                    </div>
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-600 dark:text-slate-400">
                      <span>{formatRoleLabel(u.role)}</span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          u.isActive
                            ? 'font-medium text-emerald-700 dark:text-emerald-400'
                            : 'font-medium text-red-700 dark:text-red-400'
                        }
                      >
                        {u.isActive ? 'Active' : 'Disabled'}
                      </span>
                      {u.mustChangePassword && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-medium text-amber-700 dark:text-amber-400">
                            Password change required
                          </span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        Last sign-in: {formatTimestamp(u.lastLoginAt)}
                      </span>
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setResetError(null);
                        setTempPassword('');
                        setResetTarget(u);
                      }}
                      className="inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 whitespace-nowrap transition-colors hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                      Reset password
                    </button>
                    <button
                      type="button"
                      disabled={isSelf && u.isActive}
                      onClick={() => setStatusTarget(u)}
                      title={isSelf && u.isActive ? 'You cannot disable your own account' : undefined}
                      className={`inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-medium whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                        u.isActive
                          ? 'border-red-200 bg-white text-red-700 hover:bg-red-50 dark:border-red-900/60 dark:bg-slate-950 dark:text-red-400 dark:hover:bg-red-950/40'
                          : 'border-emerald-200 bg-white text-emerald-700 hover:bg-emerald-50 dark:border-emerald-900/60 dark:bg-slate-950 dark:text-emerald-400 dark:hover:bg-emerald-950/40'
                      }`}
                    >
                      {u.isActive ? (
                        <>
                          <UserX className="h-3.5 w-3.5" aria-hidden="true" />
                          Disable
                        </>
                      ) : (
                        <>
                          <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                          Reactivate
                        </>
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Create User Modal */}
      {showCreate && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-4 backdrop-blur-xs sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-user-title"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-start justify-between gap-4">
              <h2 id="create-user-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                Create user account
              </h2>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                aria-label="Close modal"
                className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            {createError && (
              <div role="alert" className="mt-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200">
                {createError}
              </div>
            )}

            <form onSubmit={(e) => void handleCreateUser(e)} className="mt-4 space-y-4">
              <div>
                <label htmlFor="cu-username" className="block text-sm font-medium text-slate-700 dark:text-slate-300">
                  Username
                </label>
                <input
                  id="cu-username"
                  type="text"
                  required
                  autoCapitalize="none"
                  value={createUsername}
                  onChange={(e) => setCreateUsername(e.target.value)}
                  placeholder="e.g. maya"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>

              <div>
                <label htmlFor="cu-name" className="block text-sm font-medium text-slate-700 dark:text-slate-300">
                  Display name
                </label>
                <input
                  id="cu-name"
                  type="text"
                  required
                  value={createDisplayName}
                  onChange={(e) => setCreateDisplayName(e.target.value)}
                  placeholder="e.g. Maya Patel"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>

              <div>
                <label htmlFor="cu-role" className="block text-sm font-medium text-slate-700 dark:text-slate-300">
                  Role
                </label>
                <select
                  id="cu-role"
                  value={createRole}
                  onChange={(e) => setCreateRole(e.target.value as UserRole)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  <option value="student">Student</option>
                  <option value="parent">Parent</option>
                  <option value="admin">Administrator</option>
                </select>
              </div>

              <div>
                <label htmlFor="cu-password" className="block text-sm font-medium text-slate-700 dark:text-slate-300">
                  Temporary password
                </label>
                <input
                  id="cu-password"
                  type="password"
                  required
                  minLength={8}
                  value={createPassword}
                  onChange={(e) => setCreatePassword(e.target.value)}
                  placeholder="Minimum 8 characters"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>

              <label className="flex min-h-[40px] cursor-pointer items-center gap-2.5 text-sm text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={createForceChange}
                  onChange={(e) => setCreateForceChange(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 accent-[#0F2942] dark:accent-blue-500"
                />
                Require password change on first sign-in
              </label>

              <div className="flex gap-2 pt-2">
                <button
                  type="submit"
                  disabled={createSubmitting}
                  className="min-h-[44px] flex-1 rounded-xl bg-[#0F2942] px-4 text-sm font-semibold text-white hover:bg-[#173a5d] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
                >
                  {createSubmitting ? 'Creating...' : 'Create user'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="min-h-[44px] rounded-xl border border-slate-300 px-4 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reset Password Modal */}
      {resetTarget && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-4 backdrop-blur-xs sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reset-pass-title"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <h2 id="reset-pass-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              Reset password for @{resetTarget.username}
            </h2>
            <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">
              All active sessions for {resetTarget.displayName} will be signed out, and they will be forced to set a new password at next sign-in.
            </p>

            {resetError && (
              <div role="alert" className="mt-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200">
                {resetError}
              </div>
            )}

            <form onSubmit={(e) => void handleResetPassword(e)} className="mt-4 space-y-4">
              <div>
                <label htmlFor="rp-temp" className="block text-sm font-medium text-slate-700 dark:text-slate-300">
                  New temporary password
                </label>
                <input
                  id="rp-temp"
                  type="password"
                  required
                  minLength={8}
                  value={tempPassword}
                  onChange={(e) => setTempPassword(e.target.value)}
                  placeholder="Minimum 8 characters"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>

              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={resetSubmitting}
                  className="min-h-[44px] flex-1 rounded-xl bg-[#0F2942] px-4 text-sm font-semibold text-white hover:bg-[#173a5d] disabled:opacity-60 dark:bg-blue-500 dark:text-slate-950 dark:hover:bg-blue-400"
                >
                  {resetSubmitting ? 'Resetting...' : 'Reset password'}
                </button>
                <button
                  type="button"
                  onClick={() => setResetTarget(null)}
                  className="min-h-[44px] rounded-xl border border-slate-300 px-4 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Disable / Reactivate Confirmation Modal */}
      {statusTarget && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 p-4 backdrop-blur-xs sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-labelledby="status-toggle-title"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <h2 id="status-toggle-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              {statusTarget.isActive ? 'Disable account?' : 'Reactivate account?'}
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
              {statusTarget.isActive
                ? `Disabling @${statusTarget.username} immediately signs out all active sessions and prevents future sign-ins until reactivated.`
                : `Reactivating @${statusTarget.username} restores their ability to sign in with their current password and permissions.`}
            </p>
            <div className="mt-6 flex gap-2">
              <button
                type="button"
                disabled={statusSubmitting}
                onClick={() => void handleConfirmToggleStatus()}
                className={`min-h-[44px] flex-1 rounded-xl px-4 text-sm font-semibold text-white disabled:opacity-60 ${
                  statusTarget.isActive
                    ? 'bg-red-700 hover:bg-red-800 dark:bg-red-600 dark:hover:bg-red-500'
                    : 'bg-emerald-700 hover:bg-emerald-800 dark:bg-emerald-600 dark:hover:bg-emerald-500'
                }`}
              >
                {statusSubmitting
                  ? 'Updating...'
                  : statusTarget.isActive
                    ? 'Disable account'
                    : 'Reactivate account'}
              </button>
              <button
                type="button"
                onClick={() => setStatusTarget(null)}
                className="min-h-[44px] rounded-xl border border-slate-300 px-4 text-sm font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
