export type UserRole = 'admin' | 'parent' | 'student';
export type ThemeMode = 'auto' | 'light' | 'dark';
export type AuditOutcome = 'success' | 'failure' | 'denied';
export type GradingScaleType = 'numeric' | 'letter';
export type ResultStatus = 'unverified' | 'verified';
export type StoredExtractionStatus = 'none' | 'extracted' | 'scanned' | 'failed';
export type ExtractionStatus = 'extracted' | 'scanned' | 'failed';
export type ExtractionSource = 'local_pdfjs' | 'gemini_ai';
export type FlagCode = 'CA_EXAM_MISMATCH' | 'GPA_MISMATCH' | 'MISSING_FIELDS' | 'EXAM_ZERO';
export type FlagSeverity = 'warning' | 'error';

export interface ExtractionFlag {
  code: FlagCode;
  severity: FlagSeverity;
  message: string;
  field?: string;
}

export interface ExtractedCourseRow {
  courseCode: string | null;
  courseName: string | null;
  creditValue: number | null;
  caMark: number | null;
  examMark: number | null;
  finalMark: number | null;
  grade: string | null;
  flags: ExtractionFlag[];
}

export interface PdfExtractionResult {
  status: ExtractionStatus;
  source: ExtractionSource;
  message: string;
  academicYear: string | null;
  semester: string | null;
  attemptedCredits: number | null;
  creditsEarned: number | null;
  printedGpa: number | null;
  printedGpaText: string | null;
  recomputedGpa: number | null;
  rows: ExtractedCourseRow[];
  flags: ExtractionFlag[];
  pageCount: number;
  extractedCharCount: number;
  extractedAt: string;
}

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
  gradePoints: Record<string, number>;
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
  gradePoints: Record<string, number>;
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
  caMark: number | null;
  examMark: number | null;
  mark: number | null;
  grade: string;
  flags: ExtractionFlag[];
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
  gradingScaleGradePoints: Record<string, number>;
  attemptedCredits: number | null;
  creditsEarned: number | null;
  printedGpa: number | null;
  printedGpaText: string | null;
  recomputedGpa: number | null;
  gpaMismatchFlag: ExtractionFlag | null;
  extractionStatus: StoredExtractionStatus;
  extractionSource: ExtractionSource | null;
  extractionSummary: PdfExtractionResult | null;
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
  flags: ExtractionFlag[];
}
