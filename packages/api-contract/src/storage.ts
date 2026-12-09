import { z } from 'zod';
import { Timestamp, Uuid } from './common.ts';

export const STORAGE_PURPOSES = [
  'workspace_file',
  'private_material',
  'test',
  'library',
  'publication_student',
  'publication_private',
  'student_draft',
  'submission',
  'grading',
  'workspace_version',
  'student_version',
  'backup',
  'attachment',
  'organization_logo',
] as const;

export const STORAGE_STATUSES = ['reserved', 'ready', 'delete_pending', 'deleted'] as const;

export const MAX_STORAGE_OBJECT_BYTES = 25_000_000;

export const OpaqueId = z.string().regex(/^[A-Za-z0-9_-]{16,128}$/);
export type OpaqueId = z.infer<typeof OpaqueId>;

export const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
export type Sha256 = z.infer<typeof Sha256>;

/** `components.schemas.UploadReservationCreate` */
export const UploadReservationCreate = z.strictObject({
  purpose: z.enum(STORAGE_PURPOSES),
  sizeBytes: z.int().min(0).max(MAX_STORAGE_OBJECT_BYTES),
  sha256: Sha256,
  scope: z.strictObject({
    workspaceId: Uuid.optional(),
    enrollmentId: Uuid.optional(),
    problemId: Uuid.optional(),
    submissionId: Uuid.optional(),
    gradingRunId: Uuid.optional(),
    organizationId: Uuid.optional(),
  }),
});
export type UploadReservationCreate = z.infer<typeof UploadReservationCreate>;

/** `components.schemas.UploadReservation` */
export const UploadReservation = z.object({
  uploadId: OpaqueId,
  expiresAt: Timestamp,
  alreadyStored: z.boolean().optional(),
});
export type UploadReservation = z.infer<typeof UploadReservation>;

/** `components.schemas.StoredObject` */
export const StoredObject = z.object({
  objectId: OpaqueId,
  sha256: Sha256.nullable(),
  sizeBytes: z.int().min(0).nullable(),
  status: z.enum(STORAGE_STATUSES),
});
export type StoredObject = z.infer<typeof StoredObject>;

/** `components.schemas.StorageUsage` */
export const StorageUsage = z.object({
  billingAccountId: Uuid.nullable().optional(),
  planCode: z.enum(['free', 'pro', 'education']),
  accessState: z.enum(['free', 'active', 'organization_grace', 'read_only']),
  canWrite: z.boolean(),
  limitBytes: z.int().min(0),
  usedBytes: z.int().min(0),
  reservedBytes: z.int().min(0),
  pendingDeleteBytes: z.int().min(0),
  availableBytes: z.int().min(0),
  overBytes: z.int().min(0),
});
export type StorageUsage = z.infer<typeof StorageUsage>;
