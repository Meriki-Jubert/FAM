export type UserRole = 'admin' | 'parent' | 'student';
export type ThemeMode = 'auto' | 'light' | 'dark';
export type AuditOutcome = 'success' | 'failure' | 'denied';

export interface User {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  isActive: boolean;
  mustChangePassword: boolean;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
}

export interface StudentSummary {
  id: string;
  username: string;
  displayName: string;
  isActive: boolean;
  lastLoginAt: string | null;
  relationship?: string;
}

export interface ParentSummary {
  id: string;
  username: string;
  displayName: string;
  relationship: string;
}

export interface AdminOverviewStats {
  totalUsers: number;
  activeUsers: number;
  disabledUsers: number;
  admins: number;
  parents: number;
  students: number;
  familyLinks: number;
  activeSessions: number;
}

export type DashboardData =
  | { role: 'admin'; user: User; stats: AdminOverviewStats }
  | { role: 'parent'; user: User; linkedStudents: StudentSummary[] }
  | { role: 'student'; user: User; linkedParents: ParentSummary[] };

export interface FamilyLink {
  id: string;
  parentId: string;
  parentUsername: string;
  parentDisplayName: string;
  studentId: string;
  studentUsername: string;
  studentDisplayName: string;
  relationship: string;
  createdAt: string;
}

export interface AuditLogItem {
  id: string;
  actorUserId: string | null;
  actorUsername: string | null;
  actorDisplayName: string | null;
  targetUserId: string | null;
  targetUsername: string | null;
  targetDisplayName: string | null;
  action: string;
  outcome: AuditOutcome;
  details: Record<string, unknown>;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
}

export interface AuditLogResponse {
  items: AuditLogItem[];
  total: number;
  limit: number;
  offset: number;
}
