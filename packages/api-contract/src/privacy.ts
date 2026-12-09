import { z } from 'zod';
import { Me } from './account.ts';
import { Timestamp, Uuid } from './common.ts';
import { DeviceSession } from './me.ts';

/** Phase 7B schemas for `/v1/me/deletion-request`, `/v1/me/privacy-requests`, `/v1/me/privacy-export`. */

export const PRIVACY_REQUEST_KINDS = ['access', 'correction', 'deletion', 'restriction', 'withdrawal'] as const;
export const PRIVACY_REQUEST_STATUSES = ['received', 'verified', 'processing', 'completed', 'denied', 'withdrawn'] as const;
export const PRIVACY_RESOLUTION_CODES = [
  'fulfilled',
  'identity_unverified',
  'legal_retention',
  'out_of_scope',
  'request_withdrawn',
  'partially_fulfilled',
] as const;

export const DeletionRequestCreate = z.strictObject({
  acknowledge: z.literal(true),
});
export type DeletionRequestCreate = z.infer<typeof DeletionRequestCreate>;

export const PrivacyRequest = z.object({
  id: Uuid,
  kind: z.enum(PRIVACY_REQUEST_KINDS),
  status: z.enum(PRIVACY_REQUEST_STATUSES),
  resolutionCode: z.enum(PRIVACY_RESOLUTION_CODES).nullable(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  resolvedAt: Timestamp.nullable(),
});
export type PrivacyRequest = z.infer<typeof PrivacyRequest>;

export const PrivacyRequestList = z.object({
  items: z.array(PrivacyRequest),
});
export type PrivacyRequestList = z.infer<typeof PrivacyRequestList>;

export const PrivacyDataSummary = z.object({
  ownedWorkspaceCount: z.int().min(0),
  enrollmentCount: z.int().min(0),
  submissionCount: z.int().min(0),
  storageObjectCount: z.int().min(0),
  storageTotalBytes: z.int().min(0),
  openPrivacyRequestCount: z.int().min(0),
});
export type PrivacyDataSummary = z.infer<typeof PrivacyDataSummary>;

export const PrivacyExportSummary = z.object({
  exportedAt: Timestamp,
  account: Me,
  sessions: z.array(DeviceSession),
  privacyRequests: z.array(PrivacyRequest),
  dataSummary: PrivacyDataSummary,
  localDataNotice: z.string(),
});
export type PrivacyExportSummary = z.infer<typeof PrivacyExportSummary>;
