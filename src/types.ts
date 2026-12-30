export type UserRole = 'admin' | 'parent' | 'student';
export type ThemeMode = 'auto' | 'light' | 'dark';
export type AuditOutcome = 'success' | 'failure' | 'denied';
export type GradingScaleType = 'numeric' | 'letter';
export type ResultStatus = 'unverified' | 'verified';
export type StoredExtractionStatus = 'none' | 'extracted' | 'scanned' | 'failed';
export type ExtractionStatus = 'extracted' | 'scanned' | 'failed';
export type ExtractionSource = 'local_pdfjs' | 'gemini_ai';
export type FlagCode = 'CA_EXAM_MISMATCH' | 'GPA_MISMATCH' | 'MISSING_FIELDS' | 'EXAM_ZERO' | 'DUPLICATE_COURSE';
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
  aiProviderName?: string;
  aiProviderType?: string;
  aiModel?: string;
  usedFallback?: boolean;
  redactionCount?: number;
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
  | { role: 'admin'; user: User; stats: AdminOverviewStats; backupStatus: BackupStatusDTO }
  | {
      role: 'parent';
      user: User;
      linkedStudents: StudentSummary[];
      childCards: ParentChildDashboardCard[];
    }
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
  gradeEarnsCredit: Record<string, boolean>;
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
  gradeEarnsCredit: Record<string, boolean>;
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

export interface DuplicateCourseGroup {
  normalizedCode: string;
  rowNumbers: number[];
}

export interface MissingRowsWarning {
  detected: boolean;
  reason: string;
  extractedRowCount: number;
  savedRowCount: number;
  missingDuplicateCodes: string[];
  printedAttemptedCredits: number | null;
  savedAttemptedCredits: number;
}

export type ResultKind = 'regular' | 'resit';

export interface PreviousFailedAttemptRef {
  resultId: string;
  academicYear: string;
  semester: string;
  courseCode: string;
  courseName: string;
  creditValue: number;
  caMark: number | null;
  examMark: number | null;
  mark: number | null;
  grade: string;
  earnsCredit: boolean;
}

export interface ResitRowMatch {
  rowIndex: number;
  courseCode: string;
  matched: boolean;
  previousAttempt: PreviousFailedAttemptRef | null;
  reason: string;
}

export interface ResitVerifyImpact {
  retakePolicy: RetakePolicy;
  gpaBefore: number | null;
  gpaAfter: number | null;
  gpaDelta: number | null;
  clearedCourses: string[];
  stillOpenCourses: string[];
}

export interface AcademicResultSummary {
  id: string;
  studentId: string;
  studentUsername: string;
  studentDisplayName: string;
  institution: string;
  academicYear: string;
  semester: string;
  resultKind: ResultKind;
  status: ResultStatus;
  awaitingResults: boolean;
  missingRowsWarning: MissingRowsWarning | null;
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
  duplicateGroups: DuplicateCourseGroup[];
  resitMatches: ResitRowMatch[];
  extractedResitMatches: ResitRowMatch[];
  unmatchedResitCodes: string[];
}

export type RetakePolicy = 'all_attempts' | 'latest_attempt';
export type ResitStatus = 'pending' | 'registered' | 'passed';

export interface AppSettings {
  retakePolicy: RetakePolicy;
  weakCourseThreshold: number;
  maxWeeklyStudyHours: number;
  updatedAt: string | null;
}

export interface DiscrepancyWarning {
  code: 'GPA_MISMATCH' | 'CREDITS_EARNED_MISMATCH';
  resultId: string;
  semesterLabel: string;
  message: string;
}

export interface EvaluatedCourseAttempt {
  resultId: string;
  institution: string;
  academicYear: string;
  semester: string;
  semesterLabel: string;
  courseCode: string;
  courseName: string;
  creditValue: number;
  caMark: number | null;
  examMark: number | null;
  mark: number | null;
  maxScore: number | null;
  percentMark: number | null;
  grade: string;
  gradePoint: number | null;
  qualityPoints: number | null;
  earnsCredit: boolean;
  isWeak: boolean;
  weakReasons: string[];
  orderKey: string;
}

export interface SemesterGpaSummary {
  resultId: string;
  institution: string;
  academicYear: string;
  semester: string;
  label: string;
  gpa: number | null;
  cumulativeGpa: number | null;
  totalGradePoints: number;
  creditsAttempted: number;
  creditsForGpa: number;
  creditsEarned: number;
  printedGpa: number | null;
  printedGpaText: string | null;
  printedCreditsEarned: number | null;
  warnings: DiscrepancyWarning[];
  courses: EvaluatedCourseAttempt[];
}

export interface WeakCourseItem {
  courseCode: string;
  courseName: string;
  semesterLabel: string;
  creditValue: number;
  caMark: number | null;
  examMark: number | null;
  mark: number | null;
  maxScore: number | null;
  percentMark: number | null;
  grade: string;
  gradePoint: number | null;
  earnsCredit: boolean;
  reasons: string[];
}

export interface ResitAttemptDetail {
  resultId: string;
  academicYear: string;
  semester: string;
  semesterLabel: string;
  attemptNumber: number;
  caMark: number | null;
  examMark: number | null;
  mark: number | null;
  grade: string;
  gradePoint: number | null;
  earnsCredit: boolean;
  semesterGpa: number | null;
  cumulativeGpaAfter: number | null;
}

export interface ResitItem {
  courseCode: string;
  courseName: string;
  creditValue: number;
  kind: 'resit' | 'carry_over';
  lastSemesterLabel: string;
  latestGrade: string;
  latestMark: number | null;
  latestCaMark: number | null;
  latestExamMark: number | null;
  attemptCount: number;
  earnsCreditNow: boolean;
  effectiveStatus: ResitStatus;
  savedStatus: 'pending' | 'registered' | null;
  autoPassed: boolean;
  note: string | null;
  updatedAt: string | null;
  cumulativeGpaBeforePass: number | null;
  cumulativeGpaAfterLatest: number | null;
  gpaDelta: number | null;
  attempts: ResitAttemptDetail[];
}

export interface TargetGpaResult {
  possible: boolean;
  alreadyAchieved: boolean;
  neededGpa: number | null;
  neededQualityPoints: number | null;
  maxGpa: number;
  message: string;
}

export interface CourseMarkChartPoint {
  courseCode: string;
  courseName: string;
  semesterLabel: string;
  mark: number | null;
  percentMark: number | null;
  maxScore: number | null;
  caMark: number | null;
  examMark: number | null;
  grade: string;
  earnsCredit: boolean;
  isWeak: boolean;
}

export interface GpaScaleConfig {
  id: string | null;
  name: string;
  scaleType: GradingScaleType;
  maxScore: number | null;
  letterGrades: string[];
  gradePoints: Record<string, number>;
  gradeEarnsCredit: Record<string, boolean>;
}

export interface ScaleGpaReport {
  scale: GpaScaleConfig;
  maxGpa: number | null;
  retakePolicy: RetakePolicy;
  weakCourseThreshold: number;
  cumulativeGpa: number | null;
  totalGradePoints: number;
  cumulativeCreditsAttempted: number;
  cumulativeCreditsForGpa: number;
  cumulativeCreditsEarned: number;
  unmappedCourses: string[];
  semesters: SemesterGpaSummary[];
  courseMarks: CourseMarkChartPoint[];
  weakCourses: WeakCourseItem[];
  resits: ResitItem[];
  warnings: DiscrepancyWarning[];
}

export interface StudentGpaReport {
  studentId: string;
  retakePolicy: RetakePolicy;
  defaultWeakCourseThreshold: number;
  weakCourseThreshold: number;
  verifiedResultCount: number;
  unverifiedResultCount: number;
  reports: ScaleGpaReport[];
}

export type FocusSessionStatus = 'running' | 'paused' | 'completed';
export type FocusPauseReason = 'manual' | 'checkin_timeout' | null;
export type FocusEndReason = 'manual' | 'auto_3h' | null;
export type FocusCourseSource = 'result' | 'custom';

export interface FocusCourseOption {
  courseCode: string;
  courseName: string;
  creditValue: number;
  source: FocusCourseSource;
  semesterLabel: string;
  grade: string | null;
  mark: number | null;
  percentMark: number | null;
  earnsCredit: boolean | null;
  excluded: boolean;
}

export interface FocusGoals {
  dailyTargetMinutes: number;
  weeklyTargetMinutes: number;
  updatedAt: string | null;
}

export interface FocusSessionDTO {
  id: string;
  studentId: string;
  courseCode: string;
  courseName: string;
  creditValue: number;
  source: FocusCourseSource;
  status: FocusSessionStatus;
  startedAt: string;
  lastResumedAt: string | null;
  accumulatedSeconds: number;
  durationSeconds: number;
  liveElapsedSeconds: number;
  checkinPending: boolean;
  checkinPromptedAt: string | null;
  checkinDeadlineAt: string | null;
  nextCheckinAt: string | null;
  capAt: string | null;
  pauseReason: FocusPauseReason;
  endedAt: string | null;
  endReason: FocusEndReason;
}

export interface StudentLiveStatus {
  studentId: string;
  displayName: string;
  username: string;
  status: 'studying' | 'paused' | 'idle';
  courseCode: string | null;
  courseName: string | null;
  elapsedSeconds: number;
  checkinPending: boolean;
  pauseReason: FocusPauseReason;
  startedAt: string | null;
}

export interface CourseFocusAggregation {
  courseCode: string;
  courseName: string;
  todaySeconds: number;
  weekSeconds: number;
  monthSeconds: number;
  sessionCount: number;
}

export interface FocusPeriodTotals {
  todaySeconds: number;
  weekSeconds: number;
  monthSeconds: number;
  dayLabel: string;
  weekLabel: string;
  monthLabel: string;
  courses: CourseFocusAggregation[];
}

export interface CourseStudySuggestion {
  courseCode: string;
  courseName: string;
  creditValue: number;
  grade: string | null;
  factor: number;
  rawSuggestedHours: number;
  suggestedHours: number;
  trimmedHours: number;
  currentWeekHours: number;
  isWeak: boolean;
  excluded: boolean;
  reason: string;
}

export interface FocusSuggestionSummary {
  rawTotalHours: number;
  totalSuggestedHours: number;
  targetWeeklyHours: number;
  maxWeeklyHours: number;
  wasCapped: boolean;
  belowTarget: boolean;
  excludedCount: number;
}

export interface StudentFocusReport {
  studentId: string;
  timezone: string;
  serverNow: string;
  goals: FocusGoals;
  activeSession: FocusSessionDTO | null;
  lastNotice: {
    code: 'auto_3h' | 'checkin_timeout';
    message: string;
    at: string;
  } | null;
  courses: FocusCourseOption[];
  report: FocusPeriodTotals;
  suggestions: CourseStudySuggestion[];
  suggestionSummary: FocusSuggestionSummary;
  recentSessions: FocusSessionDTO[];
  deletedSessionCount: number;
}

export type LeagueBadgeId =
  | 'night_owl'
  | 'early_bird'
  | 'seven_day_fire'
  | 'comeback_kid'
  | 'target_crusher';

export interface LeagueBadgeDTO {
  id: LeagueBadgeId;
  label: string;
  description: string;
  earned: boolean;
  earnedDetail: string;
}

export interface LeagueBoardEntry {
  studentId: string;
  displayName: string;
  username: string;
  rank: number;
  tied: boolean;
  value: number;
  displayValue: string;
  gapToNextLabel: string | null;
  detail: string | null;
}

export interface ChampionStanding {
  studentId: string;
  displayName: string;
  username: string;
  rank: number;
  tied: boolean;
  weekXp: number;
  xpPct: number;
  xpComponent: number;
  goalPct: number;
  goalPctCapped: number;
  goalComponent: number;
  weekStreakDays: number;
  streakPct: number;
  streakComponent: number;
  totalScore: number;
  maths: string;
  gapToNextLabel: string | null;
}

export interface FamilyGoalDTO {
  weeklyHoursTarget: number;
  rewardText: string;
  currentWeekHours: number;
  progressPercent: number;
  remainingHours: number;
  achieved: boolean;
  updatedAt: string | null;
}

export interface PastChampionDTO {
  weekStart: string;
  weekEnd: string;
  weekLabel: string;
  winnerStudentIds: string[];
  winnerNames: string[];
  totalScore: number;
  isTie: boolean;
  breakdown: Record<string, unknown>;
  finalizedAt: string;
}

export interface StudentLeagueProfileDTO {
  studentId: string;
  displayName: string;
  username: string;
  totalXp: number;
  weekXp: number;
  todayXp: number;
  weekHours: number;
  weeklyTargetHours: number;
  goalPercent: number;
  currentStreak: number;
  longestStreak: number;
  weekStreakDays: number;
  todayQualified: boolean;
  todayMinutes: number;
  freezeAvailableThisWeek: boolean;
  freezeUsedDateThisWeek: string | null;
  badges: LeagueBadgeDTO[];
}

export interface FamilyLeagueDTO {
  timezone: string;
  weekLabel: string;
  weekStart: string;
  weekEnd: string;
  serverNow: string;
  studentCount: number;
  familyGoal: FamilyGoalDTO;
  boards: {
    studyHours: LeagueBoardEntry[];
    gpa: LeagueBoardEntry[];
    mostImproved: LeagueBoardEntry[];
    streaks: LeagueBoardEntry[];
    goalCrusher: LeagueBoardEntry[];
  };
  championStandings: ChampionStanding[];
  pastChampions: PastChampionDTO[];
  profiles: StudentLeagueProfileDTO[];
}

export interface BackupStatusDTO {
  available: boolean;
  status: 'ok' | 'failed' | 'none';
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  lastArchiveName: string | null;
  lastArchiveSizeBytes: number | null;
  archiveCount: number;
  retentionLimit: number;
  lastError: string | null;
}

export type BackupFormat = 'fams_json' | 'pg_dump_sql';

export interface BackupArchiveDTO {
  filename: string;
  sizeBytes: number;
  createdAt: string;
  isLatest: boolean;
  source: 'manual' | 'safety' | 'scheduled';
}

export interface BackupListResponseDTO {
  backupStatus: BackupStatusDTO;
  isWritable: boolean;
  retentionLimit: number;
  maxUploadBytes: number;
  archives: BackupArchiveDTO[];
}

export interface BackupTableStatDTO {
  table: string;
  rowCount: number;
}

export interface BackupInspectResultDTO {
  format: BackupFormat;
  createdAt: string | null;
  tableCount: number;
  totalRowCount: number;
  tables: BackupTableStatDTO[];
  storageFileCount: number;
  storageTotalBytes: number;
  sequenceCount: number;
  warnings: string[];
}

export interface BackupRestoreResultDTO {
  format: BackupFormat;
  tablesRestored: number;
  rowsRestored: number;
  sequencesUpdated: number;
  storageFilesRestored: number;
  safetyBackupFilename: string | null;
  preservedCurrentSession: boolean;
  warnings: string[];
}

export interface SystemResetResultDTO {
  safetyBackupFilename: string | null;
  preservedAdminCount: number;
  preservedCurrentSession: boolean;
  tablesCleared: number;
  storageFilesRemoved: number;
  keptAiProviders: boolean;
  keptGradingScales: boolean;
}

export interface ParentChildDashboardCard {
  studentId: string;
  username: string;
  displayName: string;
  relationship: string | null;
  isActive: boolean;
  lastLoginAt: string | null;
  academicYear?: string;
  programLevel?: string | null;
  department?: string | null;
  isPastYearView?: boolean;
  gpa: {
    hasVerifiedGpa: boolean;
    latestGpa: number | null;
    maxGpa: number | null;
    scaleName: string | null;
    gpaPct: number | null;
    latestSemesterLabel: string | null;
    previousSemesterLabel: string | null;
    trend: 'up' | 'down' | 'flat' | 'none';
    deltaGpa: number | null;
    deltaPct: number | null;
    unverifiedResultCount: number;
  };
  study: {
    weekHours: number;
    weeklyTargetHours: number;
    goalPercent: number;
    weekLabel: string;
  };
  streak: {
    currentStreak: number;
    longestStreak: number;
    freezeAvailableThisWeek: boolean;
    todayQualified: boolean;
  };
  weakCourses: Array<{
    courseCode: string;
    courseName: string;
    grade: string;
    reasons: string[];
  }>;
  liveStatus: StudentLiveStatus;
}

export interface ResultCommentDTO {
  id: string;
  resultId: string;
  studentId: string;
  parentCommentId: string | null;
  authorUserId: string;
  authorUsername: string;
  authorDisplayName: string;
  authorRole: 'parent' | 'student';
  body: string;
  createdAt: string;
}

export type NotificationEventType =
  | 'result_new'
  | 'result_verified'
  | 'comment_new'
  | 'gpa_change'
  | 'weekly_target_hit'
  | 'weekly_target_missed';

export type NotificationTargetTab = 'results' | 'gpa' | 'focus' | 'league' | 'home';

export interface NotificationDTO {
  id: string;
  eventType: NotificationEventType;
  title: string;
  message: string;
  targetTab: NotificationTargetTab | null;
  relatedStudentId: string | null;
  relatedResultId: string | null;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

export type ToolCategory = 'study' | 'math' | 'science' | 'language' | 'planning' | 'other';
export type ToolApprovalStatus = 'pending' | 'approved' | 'rejected';

export interface ToolManifest {
  name?: string;
  description?: string;
  category?: ToolCategory;
  version?: string;
  entry?: string;
}

export interface ToolVersionDTO {
  id: string;
  toolId: string;
  versionNumber: number;
  packageType: 'html' | 'zip';
  entryFile: string;
  originalFilename: string;
  fileCount: number;
  totalBytes: number;
  sha256Hash: string;
  manifest: ToolManifest | null;
  uploadedBy: string | null;
  uploadedByName: string | null;
  approvalStatus: ToolApprovalStatus;
  approvedAt: string | null;
  approvedByName: string | null;
  rejectionReason: string | null;
  notes: string | null;
  createdAt: string;
}

export interface ToolSummaryDTO {
  id: string;
  slug: string;
  name: string;
  description: string;
  category: ToolCategory;
  createdBy: string | null;
  createdByName: string | null;
  approvalStatus: ToolApprovalStatus;
  approvedAt: string | null;
  rejectionReason: string | null;
  activeVersionId: string | null;
  activeVersionNumber: number | null;
  latestVersionId: string | null;
  latestVersionNumber: number | null;
  pendingVersionCount: number;
  versionCount: number;
  hasSavedData: boolean;
  savedByteSize: number;
  createdAt: string;
  updatedAt: string;
}

export interface ToolDetailDTO extends ToolSummaryDTO {
  versions: ToolVersionDTO[];
}

export interface ToolLaunchResponse {
  launchUrl: string;
  bridgeId: string;
  expiresAt: string;
  versionId: string;
  versionNumber: number;
  canPersist: boolean;
}

export type PlannerEnergyLevel = 'low' | 'ok' | 'high';
export type PlannerDayType = 'school_day' | 'free_day' | 'weekend' | 'holiday';
export type PlannerSessionPeriod = 'morning' | 'afternoon' | 'night';
export type PlannerDeadlineKind = 'exam' | 'assignment';
export type PlannerItemType = 'rest' | 'study' | 'break' | 'relax';
export type PlannerItemStatus = 'pending' | 'accepted' | 'postponed' | 'dismissed' | 'completed';

export interface PlannerFixedCommitment {
  id: string;
  label: string;
  days: number[];
  startTime: string;
  endTime: string;
}

export interface PlannerMealWindow {
  id: string;
  label: string;
  startTime: string;
  endTime: string;
}

export interface PlannerWeekdaySchoolWindow {
  enabled: boolean;
  startTime: string;
  endTime: string;
}

export type PlannerWeekdaySchoolHoursMap = Record<string, PlannerWeekdaySchoolWindow>;

export interface PlannerSessionWindow {
  startTime: string;
  endTime: string;
}

export type PlannerSessionWindowMap = Record<PlannerSessionPeriod, PlannerSessionWindow>;

export interface PlannerRelaxationActivity {
  id: string;
  label: string;
  durationMinutes: number;
}

export interface PlannerSettingsDTO {
  usualLeaveTime: string;
  usualReturnTime: string;
  bedtime: string;
  wakeTime: string;
  weekdaySchoolHours: PlannerWeekdaySchoolHoursMap;
  meals: PlannerMealWindow[];
  preferredSessions: PlannerSessionPeriod[];
  sessionWindows: PlannerSessionWindowMap;
  preferredBlockMinutes: number;
  fixedCommitments: PlannerFixedCommitment[];
  relaxationActivities: PlannerRelaxationActivity[];
  updatedAt: string | null;
}

export interface PlannerCheckinDTO {
  planDate: string;
  dayType: PlannerDayType;
  isSchoolDay: boolean;
  returnTime: string | null;
  energy: PlannerEnergyLevel;
  heavyDay: boolean;
  returnTimeSource?: 'manual' | 'auto';
  autoDetectedAt?: string | null;
  updatedAt: string | null;
}

export interface PlannerDeadlineDTO {
  id: string;
  courseCode: string;
  courseName: string;
  kind: PlannerDeadlineKind;
  title: string;
  dueDate: string;
  notes: string | null;
  isCompleted: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PlannerPlanItemDTO {
  id: string;
  planId: string;
  sortOrder: number;
  itemType: PlannerItemType;
  sessionPeriod: PlannerSessionPeriod | null;
  subjectKey: string;
  courseCode: string | null;
  courseName: string | null;
  creditValue: number | null;
  title: string;
  startTime: string;
  endTime: string;
  durationMinutes: number;
  priorityScore: number;
  reason: string;
  status: PlannerItemStatus;
  focusSessionId: string | null;
  respondedAt: string | null;
  suggestedTopic?: string | null;
  topicSource?: string | null;
}

export interface PlannerDayPlanDTO {
  id: string;
  planDate: string;
  dayType: PlannerDayType;
  isSchoolDay: boolean;
  capMinutes: number;
  plannedStudyMinutes: number;
  summaryNote: string;
  planSource: 'ai' | 'rules';
  lastInstruction?: string | null;
  generatedAt: string;
  items: PlannerPlanItemDTO[];
  aiWhySummary?: string | null;
  aiProviderLabel?: string | null;
}

export interface PlannerSuppressedSuggestion {
  subjectKey: string;
  label: string;
  itemType: PlannerItemType;
  dismissedCount: number;
  acceptedCount: number;
}

export interface PlannerAdherenceDay {
  planDate: string;
  plannedStudyBlocks: number;
  acceptedBlocks: number;
  completedBlocks: number;
  postponedBlocks: number;
  dismissedBlocks: number;
  plannedStudyMinutes: number;
  actualFocusMinutes: number;
  followed: boolean;
  followPercent: number;
}

export interface PlannerAdherenceSummary {
  today: PlannerAdherenceDay | null;
  recentDays: PlannerAdherenceDay[];
  daysFollowedCount: number;
  daysPlannedCount: number;
}

export interface StudentPlannerViewDTO {
  studentId: string;
  timezone: string;
  todayDate: string;
  defaultIsSchoolDay: boolean;
  settings: PlannerSettingsDTO;
  checkin: PlannerCheckinDTO | null;
  deadlines: PlannerDeadlineDTO[];
  plan: PlannerDayPlanDTO | null;
  suppressed: PlannerSuppressedSuggestion[];
  courses: Array<{ courseCode: string; courseName: string; creditValue: number }>;
  adherence: PlannerAdherenceSummary;
  weakTopics?: Array<{ id: string; courseCode: string; topic: string; missCount: number }>;
  academicContext?: {
    department: string | null;
    programLevel: string | null;
    activeTermLabel: string | null;
    effectiveHoliday: EffectiveHolidayState;
    activeCourseFilterApplied: boolean;
  };
}

export interface ParentPlannerViewDTO {
  studentId: string;
  timezone: string;
  todayDate: string;
  deadlines: PlannerDeadlineDTO[];
  adherence: PlannerAdherenceSummary;
}

export type WrappedCardType =
  | 'intro'
  | 'total_hours'
  | 'top_course'
  | 'longest_session'
  | 'best_streak'
  | 'favourite_time'
  | 'best_month'
  | 'study_personality'
  | 'achievements'
  | 'gpa'
  | 'year_gpa'
  | 'sem_comparison'
  | 'course_jump'
  | 'biggest_growth'
  | 'resit_comebacks'
  | 'resits_cleared'
  | 'quiz_topics'
  | 'self_comparison'
  | 'family_hours'
  | 'recap';

export type WrappedCardTheme =
  | 'midnight'
  | 'emerald'
  | 'ocean'
  | 'amber'
  | 'plum'
  | 'slate'
  | 'teal'
  | 'copper';

export interface WrappedCardDTO {
  id: string;
  type: WrappedCardType;
  theme: WrappedCardTheme;
  kicker: string;
  title: string;
  heroValue: string;
  heroUnit?: string;
  subtitle: string;
  details: Array<{ label: string; value: string }>;
  bars?: Array<{ label: string; valueLabel: string; percent: number }>;
  items?: string[];
  periodLabel: string;
  studentName: string;
  dateRangeLabel: string;
}

export interface WrappedPeriodDTO {
  id: string;
  studentId: string;
  studentName: string;
  label: string;
  startDate: string;
  endDate: string;
  academicYear: string | null;
  semesterName: string | null;
  unlocked: boolean;
  daysUntilUnlock: number;
  createdAt: string;
  updatedAt: string;
}

export interface WrappedReportDTO {
  period: WrappedPeriodDTO;
  timezone: string;
  unlocked: boolean;
  isPreview: boolean;
  hasAnyData: boolean;
  cards: WrappedCardDTO[];
}

export interface YearlyWrappedUnlockStatusDTO {
  unlocked: boolean;
  sem1HasDates: boolean;
  sem2HasDates: boolean;
  sem1Ended: boolean;
  sem2Ended: boolean;
  sem1Verified: boolean;
  sem2Verified: boolean;
  sem1EndDate: string | null;
  sem2EndDate: string | null;
  reasons: string[];
}

export interface YearlyWrappedReportDTO {
  academicYear: string;
  studentId: string;
  studentName: string;
  dateRangeLabel: string | null;
  timezone: string;
  unlocked: boolean;
  isPreview: boolean;
  hasAnyData: boolean;
  unlockStatus: YearlyWrappedUnlockStatusDTO;
  cards: WrappedCardDTO[];
}

// Phase 10a: AI Providers, PDF Reading & Companions
export type AiProviderType = 'gemini' | 'huggingface' | 'groq' | 'openrouter';
export type TutorMode = 'teach' | 'guide' | 'show';

export interface AiProviderPreset {
  type: AiProviderType;
  label: string;
  endpointUrl: string | null;
  defaultModel: string;
  defaultVision: boolean;
  notes: string;
}

export interface AiProviderAdminDTO {
  id: string;
  name: string;
  providerType: AiProviderType;
  model: string;
  keyLast4: string;
  isEnabled: boolean;
  supportsVision: boolean;
  priority: number;
  lastTestStatus: 'ok' | 'error' | null;
  lastTestMessage: string | null;
  lastTestedAt: string | null;
  source: 'db' | 'env';
  createdAt: string | null;
  updatedAt: string | null;
}

export interface AiSettingsDTO {
  dailyMessageLimit: number;
  envGeminiConfigured: boolean;
  envGeminiEnabled: boolean;
  envGeminiModel: string;
  envGeminiPriority: number;
  encryptionConfigured: boolean;
}

export interface AiUsageStatus {
  dateKey: string;
  usedMessages: number;
  dailyLimit: number;
  remainingMessages: number;
  pdfReadsToday: number;
}

export interface AiAvailabilitySummary {
  available: boolean;
  hasVision: boolean;
  hasPdfCapable: boolean;
  providerCount: number;
  providers: Array<{
    name: string;
    providerType: AiProviderType;
    model: string;
    supportsVision: boolean;
  }>;
}

export interface StudyNoteDTO {
  id: string;
  title: string;
  originalFilename: string;
  fileSizeBytes: number;
  pageCount: number;
  charCount: number;
  createdAt: string;
}

export interface AiConversationDTO {
  id: string;
  title: string;
  role: 'student' | 'parent';
  tutorMode: TutorMode | null;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AiMessageDTO {
  id: string;
  conversationId: string;
  sender: 'user' | 'assistant';
  content: string;
  tutorMode: TutorMode | null;
  hasImage: boolean;
  noteIds: string[];
  providerName: string | null;
  providerType: string | null;
  model: string | null;
  usedFallback: boolean;
  isAiGenerated: boolean;
  createdAt: string;
}

export interface ParentAliasLegendItem {
  label: string;
  studentId: string;
  displayName: string;
}

export interface AiFirstExtractionMetadata {
  providerName: string | null;
  providerType: string | null;
  model: string | null;
  usedFallback: boolean;
  usedLocalBackup: boolean;
  requiresConsentForScanned: boolean;
  redactionCount: number;
  note: string | null;
}

// Phase 10b: AI Planner Extras, Quiz Room & Timetable Reader
export interface NaturalPlannerDraft {
  checkin: {
    isSchoolDay: boolean | null;
    returnTime: string | null;
    energy: PlannerEnergyLevel | null;
    heavyDay: boolean | null;
  } | null;
  exams: Array<{
    courseCode: string | null;
    courseName: string | null;
    kind: PlannerDeadlineKind;
    title: string;
    dueDate: string;
    notes: string | null;
  }>;
  summary: string;
}

export interface PlannerInsightsDTO {
  whyPlan: string;
  topics: Array<{
    courseCode: string;
    topic: string;
    source: 'notes' | 'quiz_mistake' | 'mixed' | 'local_weak_topic';
  }>;
  cached: boolean;
  usedAi: boolean;
  providerName: string | null;
  providerType: string | null;
  model: string | null;
  usedFallback: boolean;
  fallbackReason: string | null;
}

export interface TimetableExamDraftRow {
  courseCode: string | null;
  courseName: string | null;
  kind: PlannerDeadlineKind;
  title: string;
  dueDate: string | null;
  startTime: string | null;
  venue: string | null;
  notes: string | null;
}

export type QuizMode = 'quick' | 'timed' | 'weak_topics';

export interface QuizQuestionPublicDTO {
  index: number;
  question: string;
  options: string[];
  topic: string;
  courseCode: string | null;
}

export interface QuizAnswerReviewDTO {
  questionIndex: number;
  question: string;
  options: string[];
  topic: string;
  courseCode: string | null;
  selectedOption: number | null;
  correctOption: number;
  isCorrect: boolean;
  explanation: string;
}

export interface QuizSummaryDTO {
  id: string;
  title: string;
  mode: QuizMode;
  courseCode: string | null;
  noteIds: string[];
  timeLimitSeconds: number | null;
  status: 'in_progress' | 'completed';
  score: number | null;
  totalQuestions: number;
  durationSeconds: number | null;
  weakTopics: string[];
  providerName: string | null;
  providerType: string | null;
  model: string | null;
  usedFallback: boolean;
  startedAt: string;
  completedAt: string | null;
}

export interface QuizDetailDTO extends QuizSummaryDTO {
  questions: QuizQuestionPublicDTO[];
  answers: QuizAnswerReviewDTO[];
}

export interface QuizWeakTopicDTO {
  id: string;
  courseCode: string;
  topic: string;
  missCount: number;
  attemptCount: number;
  lastExplanation: string | null;
  lastMissedAt: string;
  resolvedAt: string | null;
}

// Phase 12: Academics (Student Profile, Active Terms, Enrolled Courses, CA, Resits/Carry-Overs & AI Outlook)
export type SemesterName = 'First Semester' | 'Second Semester';
export type EnrollmentType = 'regular' | 'resit' | 'carry_over';
export type HolidayModeOverride = 'auto' | 'on' | 'off';
export type HolidayKind = 'sem1_to_sem2' | 'end_of_year';
export type EarlyRiskLevel = 'low' | 'watch' | 'high';

export interface EffectiveHolidayState {
  isHoliday: boolean;
  reason: 'active_term' | 'auto_date' | 'manual_on' | 'manual_off';
  holidayKind: HolidayKind | null;
  effectiveEndDate: string | null;
  label: string;
}

export interface StudentAcademicProfileDTO {
  studentId: string;
  institution: string | null;
  faculty: string | null;
  department: string | null;
  programLevel: string | null;
  specialization: string | null;
  academicGoals: string | null;
  academicYear: string | null;
  semester: SemesterName | null;
  termStartDate: string | null;
  termEndDate: string | null;
  holidayModeOverride: HolidayModeOverride;
  holidayKindOverride: HolidayKind | null;
  setByRole: 'student' | 'admin';
  updatedAt: string | null;
  effectiveHoliday: EffectiveHolidayState;
  todayDate: string;
  knownTermDates?: Array<{
    academicYear: string;
    semester: SemesterName;
    startDate: string;
    endDate: string;
  }>;
}

export interface EnrolledCourseDTO {
  id: string;
  studentId: string;
  academicYear: string;
  semester: SemesterName;
  courseCode: string;
  courseName: string;
  creditValue: number;
  enrollmentType: EnrollmentType;
  originSemesterLabel: string | null;
  caMark: number | null;
  caMaxMark: number;
  caNotes: string | null;
  caUpdatedAt: string | null;
  source: 'manual' | 'pdf';
  isUpcomingPreview: boolean;
  riskLevel: EarlyRiskLevel;
  riskReasons: string[];
  updatedAt: string;
}

export interface CourseCaHistoryEntryDTO {
  id: string;
  enrolledCourseId: string;
  previousCaMark: number | null;
  newCaMark: number | null;
  caMaxMark: number;
  note: string | null;
  createdAt: string;
}

export interface ParsedRegistrationCourseDTO {
  courseCode: string;
  courseName: string;
  creditValue: number;
  enrollmentType: EnrollmentType;
}

export interface AttemptTimelineEntryDTO {
  source: 'verified_result' | 'enrolled_course';
  academicYear: string;
  semester: string;
  semesterLabel: string;
  attemptType: EnrollmentType;
  caMark: number | null;
  caMaxMark: number | null;
  examMark: number | null;
  finalMark: number | null;
  grade: string | null;
  earnsCredit: boolean | null;
  statusLabel: string;
  recordedAt: string | null;
}

export interface CourseAttemptHistoryGroupDTO {
  courseCode: string;
  courseName: string;
  creditValue: number;
  kind: 'resit' | 'carry_over';
  effectiveStatus: 'pending' | 'registered' | 'passed';
  targetSemester: string | null;
  note: string | null;
  attemptCount: number;
  latestGrade: string | null;
  latestSemesterLabel: string;
  isResolved: boolean;
  attempts: AttemptTimelineEntryDTO[];
}

export interface ResultMatchRowDTO {
  inputCourseCode: string;
  normalizedCode: string;
  matchStatus: 'matched' | 'ca_mismatch' | 'credit_mismatch' | 'both_mismatch' | 'unregistered';
  enrolledCourseId: string | null;
  enrolledCourseName: string | null;
  enrolledCreditValue: number | null;
  enrolledCaMark: number | null;
  enrolledCaMaxMark: number | null;
  enrollmentType: EnrollmentType | null;
  suggestedCourseName: string | null;
  suggestedCreditValue: number | null;
  suggestedCaMark: number | null;
  notes: string[];
}

export interface ResultAutoMatchSummaryDTO {
  rows: ResultMatchRowDTO[];
  matchedCount: number;
  mismatchCount: number;
  unregisteredCount: number;
}

export interface AcademicContextSourceItemDTO {
  label: string;
  count: number;
  detail: string;
}

export interface AcademicOutlookPayload {
  summary: string;
  priorityRisks: Array<{
    courseCode: string;
    level: EarlyRiskLevel;
    reason: string;
    nextAction: string;
  }>;
  nextTermFoundations: Array<{
    courseOrTopic: string;
    whyImportant: string;
    prepIdea: string;
  }>;
  actionSteps: string[];
}

export interface HolidayPrepPayload {
  headline: string;
  strategyNote: string;
  suggestedCourses: Array<{
    courseCodeOrName: string;
    priority: 'high' | 'medium' | 'light';
    why: string;
  }>;
  prepTopics: string[];
}

export interface ParentBriefPayload {
  summary: string;
  strengths: string[];
  focusAreas: string[];
  supportTips: string[];
}

export type AcademicOutlookScope =
  | 'term_outlook'
  | 'sem2_prep'
  | 'end_of_year_review'
  | 'parent_brief';

export interface AcademicOutlookDTO<TPayload = unknown> {
  scope: AcademicOutlookScope;
  payload: TPayload;
  sourcesSummary: AcademicContextSourceItemDTO[];
  usedAi: boolean;
  cached: boolean;
  providerName: string | null;
  providerType: string | null;
  model: string | null;
  usedFallback: boolean;
  generatedAt: string;
  notice: string | null;
}

export interface AcademicYearHistoryRecordDTO {
  id: string;
  studentId: string;
  academicYear: string;
  institution: string | null;
  faculty: string | null;
  department: string | null;
  programLevel: string | null;
  specialization: string | null;
  source: 'current' | 'manual' | 'backfill';
  updatedAt: string;
}

export interface SelectableAcademicYearDTO {
  academicYear: string;
  startYear: number;
  hasRecords: boolean;
  isCurrent: boolean;
  programLevel: string | null;
  department: string | null;
  source: 'current' | 'manual' | 'backfill' | 'none';
}

export interface AppReleaseDTO {
  id: string;
  versionName: string;
  versionCode: number;
  releaseNotes: string | null;
  githubReleaseUrl: string | null;
  hasServerApk: boolean;
  originalFilename: string | null;
  fileSizeBytes: number | null;
  sha256Checksum: string | null;
  downloadUrl: string | null;
  isActive: boolean;
  uploadedBy: string | null;
  uploadedByName: string | null;
  createdAt: string;
  updatedAt: string;
}

