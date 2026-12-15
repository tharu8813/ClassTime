import { z } from 'zod';
import { PageInfo, Timestamp, Uuid } from './common.ts';
import { OpaqueId, Sha256 } from './storage.ts';
import { LanguageCount } from './workspace.ts';

export const PUBLICATION_STATUSES = ['offline', 'scheduled', 'published'] as const;
export const ENROLLMENT_STATUSES = ['pending', 'active', 'blocked', 'withdrawn', 'rejected'] as const;
export const ENROLLMENT_PATCH_STATUSES = ['active', 'rejected', 'blocked'] as const;
export const EXHAUSTION_ACTIONS = ['auto', 'manual', 'practice'] as const;
export const JOIN_CODE_RE = /^[0-9]{6}$/;

/** `components.schemas.PublicationSnapshot` */
export const PublicationSnapshot = z.object({
  id: Uuid,
  versionNumber: z.int().min(1),
  sourceDraftRevision: z.int().min(1),
  sealedAt: Timestamp,
  // Present only on explicitly selected snapshot creation; not on history listing.
  lessonIds: z.array(Uuid).min(1).max(500).optional(),
});
export type PublicationSnapshot = z.infer<typeof PublicationSnapshot>;

/** Current sealed selection (not a draft or a visibility decision for an individual student). */
export const PublishedLessonSelection = z.object({
  workspaceId: Uuid,
  snapshotId: Uuid.nullable(),
  sourceDraftRevision: z.int().min(1).nullable(),
  settingsRevision: z.int().min(1),
  lessonIds: z.array(Uuid),
});
export type PublishedLessonSelection = z.infer<typeof PublishedLessonSelection>;

/** `components.schemas.PublicationSnapshotPage` */
export const PublicationSnapshotPage = z.object({
  data: z.array(PublicationSnapshot),
  page: PageInfo,
});
export type PublicationSnapshotPage = z.infer<typeof PublicationSnapshotPage>;

/** `components.schemas.PublishRequest` */
export const PublishRequest = z.strictObject({
  snapshotId: Uuid,
  expectedSettingsRevision: z.int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
  approvalRequired: z.boolean().optional(),
  joinEnabled: z.boolean().optional(),
  scheduledStartAt: Timestamp.optional(),
  scheduledEndAt: Timestamp.optional(),
});
export type PublishRequest = z.infer<typeof PublishRequest>;

/** `components.schemas.PublicationPatch` */
export const PublicationPatch = z
  .strictObject({
    approvalRequired: z.boolean().optional(),
    joinEnabled: z.boolean().optional(),
    scheduledStartAt: Timestamp.nullable().optional(),
    scheduledEndAt: Timestamp.nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'at least one field is required' });
export type PublicationPatch = z.infer<typeof PublicationPatch>;

/** `components.schemas.ActiveJoinCodeMeta` */
export const ActiveJoinCodeMeta = z.object({
  id: Uuid,
  createdAt: Timestamp,
  expiresAt: Timestamp.nullable(),
});
export type ActiveJoinCodeMeta = z.infer<typeof ActiveJoinCodeMeta>;

/** `components.schemas.PublicationDetail` */
export const PublicationDetail = z.object({
  workspaceId: Uuid,
  snapshotId: Uuid.nullable(),
  publishedDraftRevision: z.int().min(1).nullable(),
  currentDraftRevision: z.int().min(1),
  settingsRevision: z.int().min(1),
  status: z.enum(PUBLICATION_STATUSES),
  isLive: z.boolean(),
  canJoin: z.boolean(),
  approvalRequired: z.boolean(),
  joinEnabled: z.boolean(),
  scheduledStartAt: Timestamp.nullable(),
  scheduledEndAt: Timestamp.nullable(),
  publishedAt: Timestamp.nullable(),
  activeStudents: z.int().min(0),
  pendingStudents: z.int().min(0),
  studentLimit: z.int().min(0).nullable(),
  activeJoinCode: ActiveJoinCodeMeta.nullable(),
});
export type PublicationDetail = z.infer<typeof PublicationDetail>;

/** `components.schemas.JoinCodeCreate` */
export const JoinCodeCreate = z.strictObject({
  expiresAt: Timestamp.optional(),
  revokeExisting: z.boolean().optional(),
});
export type JoinCodeCreate = z.infer<typeof JoinCodeCreate>;

/** `components.schemas.JoinCodeIssued` */
export const JoinCodeIssued = z.object({
  id: Uuid,
  code: z.string().regex(JOIN_CODE_RE),
  createdAt: Timestamp,
  expiresAt: Timestamp.nullable(),
});
export type JoinCodeIssued = z.infer<typeof JoinCodeIssued>;

/** `components.schemas.JoinCodeRevoked` */
export const JoinCodeRevoked = z.object({
  id: Uuid,
  revokedAt: Timestamp,
});
export type JoinCodeRevoked = z.infer<typeof JoinCodeRevoked>;

/** `components.schemas.WorkspaceEnrollment` */
export const WorkspaceEnrollment = z.object({
  id: Uuid,
  displayName: z.string(),
  status: z.enum(ENROLLMENT_STATUSES),
  requestedAt: Timestamp,
  approvedAt: Timestamp.nullable(),
  statusChangedAt: Timestamp,
});
export type WorkspaceEnrollment = z.infer<typeof WorkspaceEnrollment>;

/** `components.schemas.WorkspaceEnrollmentPage` */
export const WorkspaceEnrollmentPage = z.object({
  data: z.array(WorkspaceEnrollment),
  page: PageInfo,
});
export type WorkspaceEnrollmentPage = z.infer<typeof WorkspaceEnrollmentPage>;

/** `components.schemas.EnrollmentStatusPatch` */
export const EnrollmentStatusPatch = z.strictObject({
  status: z.enum(ENROLLMENT_PATCH_STATUSES),
});
export type EnrollmentStatusPatch = z.infer<typeof EnrollmentStatusPatch>;

/** `components.schemas.ProblemVisibilityPut` */
export const ProblemVisibilityPut = z.strictObject({
  visible: z.boolean(),
});
export type ProblemVisibilityPut = z.infer<typeof ProblemVisibilityPut>;

/** `components.schemas.ProblemVisibility` */
export const ProblemVisibility = z.object({
  enrollmentId: Uuid,
  problemId: Uuid,
  visible: z.boolean(),
  updatedAt: Timestamp,
});
export type ProblemVisibility = z.infer<typeof ProblemVisibility>;

/** `components.schemas.ProblemDeadlinePut` */
export const ProblemDeadlinePut = z.strictObject({
  dueAt: Timestamp.nullable(),
});
export type ProblemDeadlinePut = z.infer<typeof ProblemDeadlinePut>;

/** `components.schemas.ProblemDeadline` */
export const ProblemDeadline = z.object({
  workspaceId: Uuid,
  publicationId: Uuid,
  problemId: Uuid,
  dueAt: Timestamp.nullable(),
  updatedAt: Timestamp,
});
export type ProblemDeadline = z.infer<typeof ProblemDeadline>;

/** `components.schemas.JoinWithCodeRequest` */
export const JoinWithCodeRequest = z.strictObject({
  code: z.string().regex(JOIN_CODE_RE),
});
export type JoinWithCodeRequest = z.infer<typeof JoinWithCodeRequest>;

/** `components.schemas.Enrollment` */
export const Enrollment = z.object({
  id: Uuid,
  workspaceId: Uuid,
  lessonTitle: z.string(),
  status: z.enum(ENROLLMENT_STATUSES),
  isLive: z.boolean(),
  approvalRequired: z.boolean(),
  snapshotId: Uuid.nullable(),
  versionNumber: z.int().min(1).nullable(),
  requestedAt: Timestamp,
  approvedAt: Timestamp.nullable(),
  statusChangedAt: Timestamp,
  languages: z.array(LanguageCount).optional(),
});
export type Enrollment = z.infer<typeof Enrollment>;

/** `components.schemas.EnrollmentPage` */
export const EnrollmentPage = z.object({
  data: z.array(Enrollment),
  page: PageInfo,
});
export type EnrollmentPage = z.infer<typeof EnrollmentPage>;

/** `components.schemas.StudentLessonProblem` */
export const StudentLessonProblem = z.object({
  problemId: Uuid,
  visible: z.boolean(),
  dueAt: Timestamp.nullable(),
  attemptLimit: z.int().min(0),
  exhaustionAction: z.enum(EXHAUSTION_ACTIONS),
});
export type StudentLessonProblem = z.infer<typeof StudentLessonProblem>;

/** `components.schemas.StudentLesson` */
export const StudentLesson = z.object({
  enrollmentId: Uuid,
  workspaceId: Uuid,
  snapshotId: Uuid,
  versionNumber: z.int().min(1),
  manifestObjectId: OpaqueId,
  manifestSha256: Sha256,
  problems: z.array(StudentLessonProblem),
});
export type StudentLesson = z.infer<typeof StudentLesson>;
