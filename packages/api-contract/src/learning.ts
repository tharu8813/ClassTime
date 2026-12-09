import { z } from 'zod';
import { PageInfo, Timestamp, Uuid } from './common.ts';
import { EXHAUSTION_ACTIONS } from './publication.ts';
import { OpaqueId, Sha256 } from './storage.ts';
import { TEST_VISIBILITIES } from './workspace.ts';

export const LEARNING_STATES = ['not_started', 'in_progress', 'locally_passed', 'completed'] as const;
export const LearningState = z.enum(LEARNING_STATES);
export type LearningState = z.infer<typeof LearningState>;

export const ATTEMPT_OUTCOMES = [
  'passed',
  'failed',
  'compile_error',
  'runtime_error',
  'validation_error',
  'cancelled',
] as const;
export const AttemptOutcome = z.enum(ATTEMPT_OUTCOMES);
export type AttemptOutcome = z.infer<typeof AttemptOutcome>;

export const ExhaustionAction = z.enum(EXHAUSTION_ACTIONS);
export type ExhaustionAction = z.infer<typeof ExhaustionAction>;

export const TestVisibility = z.enum(TEST_VISIBILITIES);
export type TestVisibility = z.infer<typeof TestVisibility>;

export const GRADING_SOURCES = ['teacher_local', 'trusted_server'] as const;
export const GradingSource = z.enum(GRADING_SOURCES);
export type GradingSource = z.infer<typeof GradingSource>;

export const GRADE_SOURCES = ['manual', 'verified_run'] as const;
export const GradeSource = z.enum(GRADE_SOURCES);
export type GradeSource = z.infer<typeof GradeSource>;

export const TEST_OUTCOMES = ['passed', 'failed', 'skipped', 'error'] as const;
export const TestOutcome = z.enum(TEST_OUTCOMES);
export type TestOutcome = z.infer<typeof TestOutcome>;

export const WORKSPACE_SUBMISSION_STATUSES = ['unsubmitted', 'submitted', 'pending_grading', 'graded'] as const;
export const WorkspaceSubmissionStatus = z.enum(WORKSPACE_SUBMISSION_STATUSES);
export type WorkspaceSubmissionStatus = z.infer<typeof WorkspaceSubmissionStatus>;

/** Teacher submission list sort. Sorting covers the whole filtered list (keyset cursor), never one page. */
export const WORKSPACE_SUBMISSION_SORTS = ['submitted_desc', 'submitted_asc', 'student', 'problem', 'score_desc', 'score_asc'] as const;
export const WorkspaceSubmissionSort = z.enum(WORKSPACE_SUBMISSION_SORTS);
export type WorkspaceSubmissionSort = z.infer<typeof WorkspaceSubmissionSort>;

/** `components.schemas.EnrollmentProgressItem` */
export const EnrollmentProgressItem = z.object({
  problemId: Uuid,
  snapshotId: Uuid,
  state: LearningState,
  draftRevision: z.int().min(1).nullable(),
  draftObjectId: OpaqueId.nullable(),
  draftSha256: Sha256.nullable(),
  draftSizeBytes: z.int().min(0).nullable(),
  activeSeconds: z.int().min(0),
  attemptLimit: z.int().min(0),
  exhaustionAction: ExhaustionAction,
  attempts: z.int().min(0),
  countedAttempts: z.int().min(0),
  updatedAt: Timestamp.nullable(),
});
export type EnrollmentProgressItem = z.infer<typeof EnrollmentProgressItem>;

/** `components.schemas.EnrollmentProgressList` */
export const EnrollmentProgressList = z.object({
  enrollmentId: Uuid,
  items: z.array(EnrollmentProgressItem),
});
export type EnrollmentProgressList = z.infer<typeof EnrollmentProgressList>;

/** `components.schemas.StudentProgressDetail` */
export const StudentProgressDetail = z.object({
  enrollmentId: Uuid,
  workspaceId: Uuid,
  problemId: Uuid,
  snapshotId: Uuid,
  state: LearningState,
  draftRevision: z.int().min(1).nullable(),
  draftObjectId: OpaqueId.nullable(),
  draftSha256: Sha256.nullable(),
  draftSizeBytes: z.int().min(0).nullable(),
  activeSeconds: z.int().min(0),
  attemptLimit: z.int().min(0),
  exhaustionAction: ExhaustionAction,
  attempts: z.int().min(0),
  countedAttempts: z.int().min(0),
  updatedAt: Timestamp.nullable(),
});
export type StudentProgressDetail = z.infer<typeof StudentProgressDetail>;

/** `components.schemas.StudentProgressPut` */
export const StudentProgressPut = z.strictObject({
  snapshotId: Uuid,
  state: LearningState.default('in_progress'),
  activeSeconds: z.int().min(0).max(10_000_000),
  draftObjectId: OpaqueId.nullable().optional(),
  childObjectIds: z.array(OpaqueId).max(5000).optional(),
  recordVersion: z.boolean().optional(),
});
export type StudentProgressPut = z.infer<typeof StudentProgressPut>;

/** `components.schemas.StudentProgress` */
export const StudentProgress = z.object({
  enrollmentId: Uuid,
  problemId: Uuid,
  snapshotId: Uuid,
  state: LearningState,
  draftRevision: z.int().min(1),
  draftObjectId: OpaqueId.nullable(),
  draftSha256: Sha256.nullable(),
  draftSizeBytes: z.int().min(0).nullable(),
  activeSeconds: z.int().min(0),
  updatedAt: Timestamp,
});
export type StudentProgress = z.infer<typeof StudentProgress>;

/** `components.schemas.StudentCodeVersion` */
export const StudentCodeVersion = z.object({
  id: Uuid,
  snapshotId: Uuid,
  draftRevision: z.int().min(1),
  objectId: OpaqueId,
  sha256: Sha256,
  sizeBytes: z.int().min(0),
  createdAt: Timestamp,
  retainUntil: Timestamp,
});
export type StudentCodeVersion = z.infer<typeof StudentCodeVersion>;

/** `components.schemas.StudentCodeVersionPage` */
export const StudentCodeVersionPage = z.object({
  data: z.array(StudentCodeVersion),
  page: PageInfo,
});
export type StudentCodeVersionPage = z.infer<typeof StudentCodeVersionPage>;

/** `components.schemas.ProblemAttemptCreate` */
export const ProblemAttemptCreate = z.strictObject({
  problemId: Uuid,
  snapshotId: Uuid,
  outcome: AttemptOutcome,
  practice: z.boolean().default(false),
  reportedScore: z.number().min(0).max(10_000).nullable().optional(),
  durationMs: z.int().min(0).max(86_400_000).nullable().optional(),
});
export type ProblemAttemptCreate = z.infer<typeof ProblemAttemptCreate>;

/** `components.schemas.ProblemAttempt` */
export const ProblemAttempt = z.object({
  id: Uuid,
  problemId: Uuid,
  snapshotId: Uuid,
  outcome: AttemptOutcome,
  counted: z.boolean(),
  practice: z.boolean(),
  reportedScore: z.number().min(0).nullable(),
  durationMs: z.int().min(0).nullable(),
  recordedAt: Timestamp,
  countedAttempts: z.int().min(0),
  attemptLimit: z.int().min(0),
  remainingAttempts: z.int().min(0).nullable(),
  exhaustionAction: ExhaustionAction,
});
export type ProblemAttempt = z.infer<typeof ProblemAttempt>;

/** `components.schemas.OfficialGradeSummary` */
export const OfficialGradeSummary = z.object({
  gradeId: z.int().min(1),
  score: z.number().min(0),
  maxPoints: z.number().min(0),
  passed: z.boolean(),
  source: GradeSource,
  recordedAt: Timestamp,
});
export type OfficialGradeSummary = z.infer<typeof OfficialGradeSummary>;

/** `components.schemas.SubmissionCreate` */
export const SubmissionCreate = z.strictObject({
  problemId: Uuid,
  snapshotId: Uuid,
  manifestObjectId: OpaqueId,
  sha256: Sha256,
  sizeBytes: z.int().min(0),
  childObjectIds: z.array(OpaqueId).max(5000).optional(),
});
export type SubmissionCreate = z.infer<typeof SubmissionCreate>;

/** `components.schemas.Submission` */
export const Submission = z.object({
  id: Uuid,
  problemId: Uuid,
  snapshotId: Uuid,
  submittedAt: Timestamp,
  order: z.int().min(1),
  manifestObjectId: OpaqueId,
  officialGrade: OfficialGradeSummary.nullable(),
});
export type Submission = z.infer<typeof Submission>;

/** `components.schemas.StudentSubmissionSummary` */
export const StudentSubmissionSummary = z.object({
  id: Uuid,
  problemId: Uuid,
  snapshotId: Uuid,
  submittedAt: Timestamp,
  order: z.int().min(1),
  manifestObjectId: OpaqueId,
  officialGrade: OfficialGradeSummary.nullable(),
  feedbackCount: z.int().min(0),
  hasOpenResubmissionRequest: z.boolean(),
});
export type StudentSubmissionSummary = z.infer<typeof StudentSubmissionSummary>;

/** `components.schemas.StudentSubmissionPage` */
export const StudentSubmissionPage = z.object({
  data: z.array(StudentSubmissionSummary),
  page: PageInfo,
});
export type StudentSubmissionPage = z.infer<typeof StudentSubmissionPage>;

/** `components.schemas.PublicTestResult` */
export const PublicTestResult = z.object({
  testRef: z.string(),
  outcome: TestOutcome,
  earnedPoints: z.number().min(0),
  maxPoints: z.number().min(0),
  durationMs: z.int().min(0).nullable(),
});
export type PublicTestResult = z.infer<typeof PublicTestResult>;

/** `components.schemas.StudentFeedback` */
export const StudentFeedback = z.object({
  id: Uuid,
  submissionId: Uuid,
  authorId: Uuid,
  body: z.string(),
  filePath: z.string().nullable(),
  lineStart: z.int().min(1).nullable(),
  lineEnd: z.int().min(1).nullable(),
  createdAt: Timestamp,
});
export type StudentFeedback = z.infer<typeof StudentFeedback>;

/** `components.schemas.StudentFeedbackCreate` */
export const StudentFeedbackCreate = z.strictObject({
  body: z.string().trim().min(1).max(20_000),
  filePath: z.string().min(1).max(240).nullable().optional(),
  lineStart: z.int().min(1).nullable().optional(),
  lineEnd: z.int().min(1).nullable().optional(),
});
export type StudentFeedbackCreate = z.infer<typeof StudentFeedbackCreate>;

/** `components.schemas.ResubmissionRequest` */
export const ResubmissionRequest = z.object({
  id: Uuid,
  submissionId: Uuid,
  requestedBy: Uuid.nullable().optional(),
  message: z.string(),
  requestedAt: Timestamp,
  expiresAt: Timestamp.nullable(),
  fulfilledBy: Uuid.nullable(),
  closedAt: Timestamp.nullable(),
});
export type ResubmissionRequest = z.infer<typeof ResubmissionRequest>;

/** `components.schemas.ResubmissionRequestCreate` */
export const ResubmissionRequestCreate = z.strictObject({
  message: z.string().max(20_000).default(''),
  expiresAt: Timestamp.nullable().optional(),
});
export type ResubmissionRequestCreate = z.infer<typeof ResubmissionRequestCreate>;

/** `components.schemas.StudentSubmissionDetail` */
export const StudentSubmissionDetail = z.object({
  id: Uuid,
  enrollmentId: Uuid,
  workspaceId: Uuid,
  problemId: Uuid,
  snapshotId: Uuid,
  submittedAt: Timestamp,
  order: z.int().min(1),
  manifestObjectId: OpaqueId,
  sha256: Sha256,
  sizeBytes: z.int().min(0),
  officialGrade: OfficialGradeSummary.nullable(),
  publicTests: z.array(PublicTestResult),
  feedback: z.array(StudentFeedback),
  resubmissionRequests: z.array(ResubmissionRequest),
});
export type StudentSubmissionDetail = z.infer<typeof StudentSubmissionDetail>;

/** `components.schemas.WorkspaceSubmissionItem` */
export const WorkspaceSubmissionItem = z.object({
  enrollmentId: Uuid,
  studentId: Uuid,
  studentDisplayName: z.string(),
  problemId: Uuid,
  submissionId: Uuid.nullable(),
  snapshotId: Uuid,
  submittedAt: Timestamp.nullable(),
  order: z.int().min(1).nullable(),
  status: WorkspaceSubmissionStatus,
  officialScore: z.number().min(0).nullable(),
  maxPoints: z.number().min(0),
  officialPassed: z.boolean().nullable(),
  hasOpenResubmissionRequest: z.boolean(),
  /** Submitted after the problem's current deadline. Always false for unsubmitted rows. */
  isLate: z.boolean(),
  feedbackCount: z.int().min(0),
});
export type WorkspaceSubmissionItem = z.infer<typeof WorkspaceSubmissionItem>;

/** `components.schemas.WorkspaceSubmissionPage` */
export const WorkspaceSubmissionPage = z.object({
  data: z.array(WorkspaceSubmissionItem),
  page: PageInfo,
});
export type WorkspaceSubmissionPage = z.infer<typeof WorkspaceSubmissionPage>;

/** `components.schemas.SubmissionManifestRef` */
export const SubmissionManifestRef = z.object({
  submissionId: Uuid,
  manifestObjectId: OpaqueId,
  sha256: Sha256,
  sizeBytes: z.int().min(0),
  snapshotId: Uuid,
  problemId: Uuid,
  enrollmentId: Uuid,
});
export type SubmissionManifestRef = z.infer<typeof SubmissionManifestRef>;

/** `components.schemas.GradingTestResultInput` */
export const GradingTestResultInput = z.strictObject({
  testRef: z.string().min(1).max(100),
  visibility: TestVisibility,
  outcome: TestOutcome,
  earnedPoints: z.number().min(0),
  maxPoints: z.number().min(0),
  durationMs: z.int().min(0).nullable().optional(),
});
export type GradingTestResultInput = z.infer<typeof GradingTestResultInput>;

/** `components.schemas.GradingTestResult` */
export const GradingTestResult = z.object({
  testRef: z.string(),
  visibility: TestVisibility,
  outcome: TestOutcome,
  earnedPoints: z.number().min(0),
  maxPoints: z.number().min(0),
  durationMs: z.int().min(0).nullable(),
});
export type GradingTestResult = z.infer<typeof GradingTestResult>;

/** `components.schemas.GradingRunCreate` */
export const GradingRunCreate = z.strictObject({
  outcome: z.enum(['completed', 'failed']),
  score: z.number().min(0).nullable(),
  passed: z.boolean().nullable(),
  engineVersion: z.string().min(1).max(100),
  detailsObjectId: OpaqueId.nullable().optional(),
  recordAsOfficialGrade: z.boolean().default(true),
  tests: z.array(GradingTestResultInput).max(500).default([]),
});
export type GradingRunCreate = z.infer<typeof GradingRunCreate>;

/** `components.schemas.GradingRun` */
export const GradingRun = z.object({
  id: Uuid,
  submissionId: Uuid,
  source: GradingSource,
  graderUserId: Uuid.nullable(),
  outcome: z.enum(['completed', 'failed']),
  score: z.number().min(0).nullable(),
  passed: z.boolean().nullable(),
  engineVersion: z.string(),
  detailsObjectId: OpaqueId.nullable(),
  gradedAt: Timestamp,
  tests: z.array(GradingTestResult),
});
export type GradingRun = z.infer<typeof GradingRun>;

/** `components.schemas.OfficialGrade` */
export const OfficialGrade = z.object({
  id: z.int().min(1),
  submissionId: Uuid,
  gradingRunId: Uuid.nullable(),
  source: GradeSource,
  recordedBy: Uuid,
  score: z.number().min(0),
  maxPoints: z.number().min(0),
  passed: z.boolean(),
  reason: z.string(),
  recordedAt: Timestamp,
});
export type OfficialGrade = z.infer<typeof OfficialGrade>;

/** `components.schemas.WorkspaceSubmissionDetail` */
export const WorkspaceSubmissionDetail = z.object({
  id: Uuid,
  workspaceId: Uuid,
  enrollmentId: Uuid,
  studentId: Uuid,
  studentDisplayName: z.string(),
  problemId: Uuid,
  snapshotId: Uuid,
  gradingVersion: z.int().min(1),
  maxPoints: z.number().min(0),
  submittedAt: Timestamp,
  order: z.int().min(1),
  manifestObjectId: OpaqueId,
  sha256: Sha256,
  sizeBytes: z.int().min(0),
  /** The problem's current deadline, or null when none is set. */
  dueAt: Timestamp.nullable(),
  isLate: z.boolean(),
  officialGrade: OfficialGradeSummary.nullable(),
  gradingRuns: z.array(GradingRun),
  grades: z.array(OfficialGrade),
  feedback: z.array(StudentFeedback),
  resubmissionRequests: z.array(ResubmissionRequest),
});
export type WorkspaceSubmissionDetail = z.infer<typeof WorkspaceSubmissionDetail>;

/** `components.schemas.BatchGradingRunItem` */
export const BatchGradingRunItem = z.strictObject({
  submissionId: Uuid,
  requestId: Uuid,
  outcome: z.enum(['completed', 'failed']),
  score: z.number().min(0).nullable(),
  passed: z.boolean().nullable(),
  engineVersion: z.string().min(1).max(100),
  detailsObjectId: OpaqueId.nullable().optional(),
  recordAsOfficialGrade: z.boolean().default(true),
  tests: z.array(GradingTestResultInput).max(500).default([]),
});
export type BatchGradingRunItem = z.infer<typeof BatchGradingRunItem>;

/** `components.schemas.BatchGradingRunCreate` */
export const BatchGradingRunCreate = z.strictObject({
  items: z.array(BatchGradingRunItem).min(1).max(25),
});
export type BatchGradingRunCreate = z.infer<typeof BatchGradingRunCreate>;

/** `components.schemas.BatchGradingRunItemResult` */
export const BatchGradingRunItemResult = z.object({
  submissionId: Uuid,
  ok: z.boolean(),
  gradingRun: GradingRun.nullable().optional(),
  officialGrade: OfficialGrade.nullable().optional(),
  error: z
    .object({
      code: z.string(),
      message: z.string(),
    })
    .optional(),
});
export type BatchGradingRunItemResult = z.infer<typeof BatchGradingRunItemResult>;

/** `components.schemas.BatchGradingRunResult` */
export const BatchGradingRunResult = z.object({
  results: z.array(BatchGradingRunItemResult),
});
export type BatchGradingRunResult = z.infer<typeof BatchGradingRunResult>;

/** `components.schemas.ManualGradeCreate` */
export const ManualGradeCreate = z.strictObject({
  score: z.number().min(0),
  passed: z.boolean(),
  reason: z.string().trim().min(1).max(2000),
});
export type ManualGradeCreate = z.infer<typeof ManualGradeCreate>;

/** `components.schemas.GradebookProblemCell` */
export const GradebookProblemCell = z.object({
  problemId: Uuid,
  snapshotId: Uuid,
  learningState: LearningState,
  attempts: z.int().min(0),
  countedAttempts: z.int().min(0),
  reportedActiveSeconds: z.int().min(0),
  officialScore: z.number().min(0).nullable(),
  officialMaxPoints: z.number().min(0).nullable(),
  officialPassed: z.boolean().nullable(),
  currentMaxPoints: z.number().min(0),
  /** Officially graded submission, or the newest submission when not graded yet. */
  latestSubmissionId: Uuid.nullable(),
  /** The cell's newest submission was submitted after the current deadline. */
  isLate: z.boolean(),
  feedbackCount: z.int().min(0),
});
export type GradebookProblemCell = z.infer<typeof GradebookProblemCell>;

/** `components.schemas.GradebookStudentRow` */
export const GradebookStudentRow = z.object({
  enrollmentId: Uuid,
  studentId: Uuid,
  displayName: z.string(),
  visibleProblems: z.int().min(0),
  completedOrGradedProblems: z.int().min(0),
  gradedProblems: z.int().min(0),
  officiallyPassedProblems: z.int().min(0),
  officialScoreTotal: z.number().min(0),
  gradedMaxPointsTotal: z.number().min(0),
  currentMaxPointsTotal: z.number().min(0),
  reportedActiveSeconds: z.int().min(0),
  countedAttempts: z.int().min(0),
  problems: z.array(GradebookProblemCell),
});
export type GradebookStudentRow = z.infer<typeof GradebookStudentRow>;

/** `components.schemas.GradebookProblemStat` */
export const GradebookProblemStat = z.object({
  problemId: Uuid,
  submittedStudents: z.int().min(0),
  gradedStudents: z.int().min(0),
  passedStudents: z.int().min(0),
  averageScore: z.number().min(0).nullable(),
  averageActiveSeconds: z.number().min(0).nullable(),
});
export type GradebookProblemStat = z.infer<typeof GradebookProblemStat>;

/** `components.schemas.WorkspaceGradebook` */
export const WorkspaceGradebook = z.object({
  workspaceId: Uuid,
  students: z.array(GradebookStudentRow),
  problemStats: z.array(GradebookProblemStat),
});
export type WorkspaceGradebook = z.infer<typeof WorkspaceGradebook>;

/** `components.schemas.AnnouncementCreate` */
export const AnnouncementCreate = z.strictObject({
  title: z.string().trim().min(1).max(150),
  body: z.string().trim().min(1).max(20_000),
});
export type AnnouncementCreate = z.infer<typeof AnnouncementCreate>;

/** `components.schemas.Announcement` */
export const Announcement = z.object({
  id: Uuid,
  publicationId: Uuid,
  authorId: Uuid,
  authorDisplayName: z.string(),
  title: z.string(),
  body: z.string(),
  createdAt: Timestamp,
  withdrawnAt: Timestamp.nullable(),
});
export type Announcement = z.infer<typeof Announcement>;

/** `components.schemas.AnnouncementPage` */
export const AnnouncementPage = z.object({
  data: z.array(Announcement),
  page: PageInfo,
});
export type AnnouncementPage = z.infer<typeof AnnouncementPage>;
