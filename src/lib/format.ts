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

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDurationHms(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatDurationShort(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  if (h === 0 && m === 0) return safe > 0 ? `${safe}s` : '0m';
  if (h === 0) return `${m}m`;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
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
  'admin.grading_scale_created': 'Grading scale created',
  'admin.grading_scale_updated': 'Grading scale updated',
  'admin.grading_scale_assigned': 'Grading scale assigned',
  'result.uploaded': 'Result PDF uploaded',
  'result.replaced': 'Result PDF replaced',
  'result.deleted': 'Result deleted (PDF kept)',
  'result.grade_added': 'Grade added',
  'result.grade_updated': 'Grade edited',
  'result.grade_deleted': 'Grade deleted',
  'result.verified': 'Grades verified',
  'result.unverified': 'Returned to unverified',
  'result.auto_extracted': 'PDF auto-read (local)',
  'result.ai_extracted': 'PDF read (AI fallback)',
  'admin.settings_updated': 'Academic settings updated',
  'gpa.resit_status_updated': 'Resit status updated',
  'focus.course_added': 'Focus course added',
  'focus.course_exclusion_updated': 'Course exclusion updated',
  'focus.goals_updated': 'Study goals updated',
  'focus.session_started': 'Focus session started',
  'focus.session_paused': 'Focus session paused',
  'focus.session_resumed': 'Focus session resumed',
  'focus.session_stopped': 'Focus session stopped',
  'focus.session_deleted': 'Focus session deleted',
  'league.family_goal_updated': 'Family goal updated',
  'result.comment_added': 'Result comment added',
  'tool.uploaded': 'Tool uploaded',
  'tool.version_uploaded': 'Tool version uploaded',
  'tool.approved': 'Tool approved',
  'tool.rejected': 'Tool rejected',
  'tool.rolled_back': 'Tool rolled back',
  'tool.deleted': 'Tool deleted',
  'planner.settings_updated': 'Planner routine updated',
  'planner.deadline_added': 'Exam/assignment added',
  'wrapped.period_created': 'Wrapped semester added',
  'wrapped.period_updated': 'Wrapped semester updated',
  'wrapped.period_deleted': 'Wrapped semester deleted',
  'admin.ai_provider_added': 'AI provider added',
  'admin.ai_provider_updated': 'AI provider updated',
  'admin.ai_provider_removed': 'AI provider removed',
  'admin.ai_settings_updated': 'AI settings updated',
  'admin.backup_created': 'Backup created',
  'admin.backup_exported': 'Backup snapshot exported',
  'admin.backup_restored': 'Backup restored',
  'admin.backup_deleted': 'Backup deleted',
  'ai.notice_acknowledged': 'AI data notice accepted',
  'ai.study_note_uploaded': 'Study note PDF uploaded',
  'ai.tutor_reply': 'AI tutor answered',
  'ai.parent_reply': 'AI parent companion answered',
  'ai.chat_deleted': 'AI chat deleted',
  'planner.ai_draft_parsed': 'Planner quick update parsed',
  'planner.timetable_read': 'Exam timetable read',
  'planner.timetable_imported': 'Timetable exams saved',
  'quiz.generated': 'Practice quiz generated',
  'quiz.submitted': 'Practice quiz submitted',
  'academics.profile_updated': 'Academic profile updated',
  'academics.term_overridden': 'Active term updated (admin)',
  'academics.courses_saved': 'Enrolled courses saved',
  'academics.registration_pdf_read': 'Registration PDF read',
  'academics.ca_updated': 'CA mark updated',
};

export function formatAuditAction(action: string): string {
  return ACTION_LABELS[action] ?? action;
}

export const RESULT_AUDIT_ACTION_OPTIONS = [
  { value: 'all', label: 'All result events' },
  { value: 'result.uploaded', label: 'Result PDF uploaded' },
  { value: 'result.replaced', label: 'Result PDF replaced' },
  { value: 'result.deleted', label: 'Result deleted' },
  { value: 'result.grade_added', label: 'Grade added' },
  { value: 'result.grade_updated', label: 'Grade edited' },
  { value: 'result.grade_deleted', label: 'Grade deleted' },
  { value: 'result.verified', label: 'Grades verified' },
  { value: 'result.unverified', label: 'Returned to unverified' },
  { value: 'result.auto_extracted', label: 'PDF auto-read (local)' },
  { value: 'result.ai_extracted', label: 'PDF read (AI fallback)' },
  { value: 'result.comment_added', label: 'Result comment added' },
];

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
  { value: 'admin.grading_scale_created', label: 'Grading scale created' },
  { value: 'admin.grading_scale_updated', label: 'Grading scale updated' },
  { value: 'admin.grading_scale_assigned', label: 'Grading scale assigned' },
  { value: 'admin.settings_updated', label: 'Academic settings updated' },
  { value: 'gpa.resit_status_updated', label: 'Resit status updated' },
  { value: 'focus.course_added', label: 'Focus course added' },
  { value: 'focus.course_exclusion_updated', label: 'Course exclusion updated' },
  { value: 'focus.goals_updated', label: 'Study goals updated' },
  { value: 'focus.session_started', label: 'Focus session started' },
  { value: 'focus.session_paused', label: 'Focus session paused' },
  { value: 'focus.session_resumed', label: 'Focus session resumed' },
  { value: 'focus.session_stopped', label: 'Focus session stopped' },
  { value: 'focus.session_deleted', label: 'Focus session deleted' },
  { value: 'league.family_goal_updated', label: 'Family goal updated' },
  { value: 'tool.uploaded', label: 'Tool uploaded' },
  { value: 'tool.version_uploaded', label: 'Tool version uploaded' },
  { value: 'tool.approved', label: 'Tool approved' },
  { value: 'tool.rejected', label: 'Tool rejected' },
  { value: 'tool.rolled_back', label: 'Tool rolled back' },
  { value: 'tool.deleted', label: 'Tool deleted' },
  { value: 'planner.settings_updated', label: 'Planner routine updated' },
  { value: 'planner.deadline_added', label: 'Exam/assignment added' },
  { value: 'wrapped.period_created', label: 'Wrapped semester added' },
  { value: 'wrapped.period_updated', label: 'Wrapped semester updated' },
  { value: 'wrapped.period_deleted', label: 'Wrapped semester deleted' },
  { value: 'admin.ai_provider_added', label: 'AI provider added' },
  { value: 'admin.ai_provider_updated', label: 'AI provider updated' },
  { value: 'admin.ai_provider_removed', label: 'AI provider removed' },
  { value: 'admin.ai_settings_updated', label: 'AI settings updated' },
  { value: 'admin.backup_created', label: 'Backup created' },
  { value: 'admin.backup_exported', label: 'Backup snapshot exported' },
  { value: 'admin.backup_restored', label: 'Backup restored' },
  { value: 'admin.backup_deleted', label: 'Backup deleted' },
  { value: 'ai.study_note_uploaded', label: 'Study note PDF uploaded' },
  { value: 'ai.tutor_reply', label: 'AI tutor answered' },
  { value: 'ai.parent_reply', label: 'AI parent companion answered' },
  { value: 'academics.profile_updated', label: 'Academic profile updated' },
  { value: 'academics.term_overridden', label: 'Active term updated (admin)' },
  { value: 'academics.courses_saved', label: 'Enrolled courses saved' },
  { value: 'academics.registration_pdf_read', label: 'Registration PDF read' },
  { value: 'academics.ca_updated', label: 'CA mark updated' },
  ...RESULT_AUDIT_ACTION_OPTIONS.filter((opt) => opt.value !== 'all'),
];

export function formatGradeSnapshot(value: unknown): string {
  if (!value || typeof value !== 'object') return String(value ?? '');
  const obj = value as Record<string, unknown>;
  const code = obj.courseCode ? String(obj.courseCode) : '';
  const name = obj.courseName ? String(obj.courseName) : '';
  const credit = obj.creditValue !== undefined ? `${obj.creditValue} cr` : '';
  const ca = obj.caMark !== null && obj.caMark !== undefined ? `CA ${obj.caMark}` : '';
  const exam = obj.examMark !== null && obj.examMark !== undefined ? `Exam ${obj.examMark}` : '';
  const mark = obj.mark !== null && obj.mark !== undefined ? `final ${obj.mark}` : '';
  const grade = obj.grade ? `grade ${obj.grade}` : '';
  return [code, name, credit, ca, exam, mark, grade].filter(Boolean).join(' · ');
}
