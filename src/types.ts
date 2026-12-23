export type UserRole = 'admin' | 'parent' | 'student';
export type ThemeMode = 'auto' | 'light' | 'dark';
export type AuditOutcome = 'success' | 'failure' | 'denied';
export type GradingScaleType = 'numeric' | 'letter';
export type ResultStatus = 'unverified' | 'verified';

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

export interface GradingScale {
  id: string;
  name: string;
  scaleType: GradingScaleType;
  maxScore: number | null;
  letterGrades: string[];
  description: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StudentScaleAssignment {
  studentId: string;
  studentUsername: string;
  studentDisplayName: string;
  gradingScaleId: string | null;
  gradingScaleName: string | null;
  scaleType: GradingScaleType | null;
  maxScore: number | null;
  letterGrades: string[];
  assignedAt: string | null;
}

export interface ResultDocument {
  id: string;
  resultId: string;
  studentId: string;
  uploadedBy: string | null;
  uploadedByUsername: string | null;
  originalFilename: string;
  storedFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  sha256Hash: string;
  versionNumber: number;
  isActive: boolean;
  replacedAt: string | null;
  deletedAt: string | null;
  uploadedAt: string;
}

export interface ResultGrade {
  id: string;
  resultId: string;
  courseCode: string;
  courseName: string;
  creditValue: number;
  mark: number | null;
  grade: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface AcademicResultSummary {
  id: string;
  studentId: string;
  studentUsername: string;
  studentDisplayName: string;
  institution: string;
  academicYear: string;
  semester: string;
  status: ResultStatus;
  verifiedAt: string | null;
  verifiedByUsername: string | null;
  deletedAt: string | null;
  gradingScaleId: string | null;
  gradingScaleName: string | null;
  gradingScaleType: GradingScaleType | null;
  gradingScaleMaxScore: number | null;
  gradingScaleLetterGrades: string[];
  gradeCount: number;
  currentDocument: {
    id: string;
    originalFilename: string;
    fileSizeBytes: number;
    sha256Hash: string;
    versionNumber: number;
    uploadedAt: string;
    uploadedByUsername: string | null;
  } | null;
  createdAt: string;
  updatedAt: string;
}

export interface AcademicResultDetail extends AcademicResultSummary {
  grades: ResultGrade[];
  documents: ResultDocument[];
}
