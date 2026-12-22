import type { UserRole } from '../types';

export function formatRoleLabel(role: UserRole): string {
  if (role === 'admin') return 'Administrator';
  if (role === 'parent') return 'Parent';
  return 'Student';
}

export function formatTimestamp(iso: string | null): string {
  if (!iso) return 'Never';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Unknown';
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

const ACTION_LABELS: Record<string, string> = {
  'system.seed_admin': 'Initial admin created',
  'auth.login_success': 'Sign-in succeeded',
  'auth.login_failed': 'Sign-in failed',
  'auth.login_blocked_disabled': 'Disabled account blocked',
  'auth.login_rate_limited': 'Sign-in rate limited',
  'auth.logout': 'Signed out',
  'auth.password_changed': 'Password changed',
  'auth.password_change_failed': 'Password change failed',
  'authz.denied': 'Permission denied',
  'admin.user_created': 'User created',
  'admin.user_disabled': 'User disabled',
  'admin.user_reactivated': 'User reactivated',
  'admin.password_reset': 'Password reset',
  'admin.link_created': 'Family link created',
  'admin.link_removed': 'Family link removed',
};

export function formatAuditAction(action: string): string {
  return ACTION_LABELS[action] ?? action;
}

export const AUDIT_ACTION_OPTIONS = [
  { value: 'all', label: 'All events' },
  { value: 'auth.login_success', label: 'Sign-in succeeded' },
  { value: 'auth.login_failed', label: 'Sign-in failed' },
  { value: 'auth.login_blocked_disabled', label: 'Disabled account blocked' },
  { value: 'auth.login_rate_limited', label: 'Rate limited' },
  { value: 'auth.logout', label: 'Signed out' },
  { value: 'auth.password_changed', label: 'Password changed' },
  { value: 'authz.denied', label: 'Permission denied' },
  { value: 'admin.user_created', label: 'User created' },
  { value: 'admin.user_disabled', label: 'User disabled' },
  { value: 'admin.user_reactivated', label: 'User reactivated' },
  { value: 'admin.password_reset', label: 'Password reset' },
  { value: 'admin.link_created', label: 'Family link created' },
  { value: 'admin.link_removed', label: 'Family link removed' },
];
