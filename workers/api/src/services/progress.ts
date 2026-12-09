import {
  EnrollmentProgressItem,
  ProblemAttempt,
  StudentCodeVersion,
  StudentProgress,
  StudentProgressDetail,
} from '../../../../packages/api-contract/src/index.ts';
import type {
  EnrollmentProgressRow,
  ProblemAttemptRow,
  StudentCodeVersionRow,
  StudentProgressDetailRow,
  UpsertStudentProgressRow,
} from '../db/progress.ts';
import { isoTimestamp } from '../db/upstream.ts';
import { ApiError } from '../errors.ts';
import { uuidToOpaqueId } from '../storage/opaque-id.ts';

const IF_MATCH_ZERO_OR_POS_RE = /^"(\d{1,12})"$/;

/**
 * Parses `If-Match` for student progress upsert:
 * omitted / empty -> `null` (unconditional), `"0"` -> `0` (create-only), `"<n>"` -> `n`.
 */
export function parseProgressIfMatch(header: string | undefined): number | null {
  if (header === undefined || header.trim() === '') {
    return null;
  }
  const match = IF_MATCH_ZERO_OR_POS_RE.exec(header.trim());
  if (!match) {
    throw new ApiError('invalid_request', { details: [{ field: 'If-Match', issue: 'invalid_format' }] });
  }
  const rev = Number(match[1]);
  if (!Number.isSafeInteger(rev) || rev < 0) {
    throw new ApiError('invalid_request', { details: [{ field: 'If-Match', issue: 'invalid_format' }] });
  }
  return rev;
}

export function toEnrollmentProgressItem(row: EnrollmentProgressRow): EnrollmentProgressItem {
  return EnrollmentProgressItem.parse({
    problemId: row.problem_id,
    snapshotId: row.snapshot_id,
    state: row.state,
    draftRevision: row.draft_revision === null ? null : Number(row.draft_revision),
    draftObjectId: row.draft_object_request_id ? uuidToOpaqueId(row.draft_object_request_id) : null,
    draftSha256: row.draft_sha256,
    draftSizeBytes: row.draft_size_bytes === null ? null : Number(row.draft_size_bytes),
    activeSeconds: Number(row.active_seconds),
    attemptLimit: Number(row.attempt_limit),
    exhaustionAction: row.exhaustion_action,
    attempts: Number(row.attempts),
    countedAttempts: Number(row.counted_attempts),
    updatedAt: row.updated_at ? isoTimestamp(row.updated_at) : null,
  });
}

export function toStudentProgressDetail(row: StudentProgressDetailRow): StudentProgressDetail {
  return StudentProgressDetail.parse({
    enrollmentId: row.enrollment_id,
    workspaceId: row.workspace_id,
    problemId: row.problem_id,
    snapshotId: row.snapshot_id,
    state: row.state,
    draftRevision: row.draft_revision === null ? null : Number(row.draft_revision),
    draftObjectId: row.draft_object_request_id ? uuidToOpaqueId(row.draft_object_request_id) : null,
    draftSha256: row.draft_sha256,
    draftSizeBytes: row.draft_size_bytes === null ? null : Number(row.draft_size_bytes),
    activeSeconds: Number(row.active_seconds),
    attemptLimit: Number(row.attempt_limit),
    exhaustionAction: row.exhaustion_action,
    attempts: Number(row.attempts),
    countedAttempts: Number(row.counted_attempts),
    updatedAt: row.updated_at ? isoTimestamp(row.updated_at) : null,
  });
}

export function toStudentProgress(row: UpsertStudentProgressRow): StudentProgress {
  return StudentProgress.parse({
    enrollmentId: row.enrollment_id,
    problemId: row.problem_id,
    snapshotId: row.snapshot_id,
    state: row.state,
    draftRevision: Number(row.draft_revision),
    draftObjectId: row.draft_object_request_id ? uuidToOpaqueId(row.draft_object_request_id) : null,
    draftSha256: row.draft_sha256,
    draftSizeBytes: row.draft_size_bytes === null ? null : Number(row.draft_size_bytes),
    activeSeconds: Number(row.active_seconds),
    updatedAt: isoTimestamp(row.updated_at),
  });
}

export function toStudentCodeVersion(row: StudentCodeVersionRow): StudentCodeVersion {
  return StudentCodeVersion.parse({
    id: row.id,
    snapshotId: row.snapshot_id,
    draftRevision: Number(row.draft_revision),
    objectId: uuidToOpaqueId(row.object_request_id),
    sha256: row.sha256,
    sizeBytes: Number(row.size_bytes),
    createdAt: isoTimestamp(row.created_at),
    retainUntil: isoTimestamp(row.retain_until),
  });
}

export function toProblemAttempt(row: ProblemAttemptRow): ProblemAttempt {
  return ProblemAttempt.parse({
    id: row.id,
    problemId: row.problem_id,
    snapshotId: row.snapshot_id,
    outcome: row.outcome,
    counted: row.counted,
    practice: row.practice,
    reportedScore: row.reported_score === null ? null : Number(row.reported_score),
    durationMs: row.duration_ms === null ? null : Number(row.duration_ms),
    recordedAt: isoTimestamp(row.recorded_at),
    countedAttempts: Number(row.counted_attempts),
    attemptLimit: Number(row.attempt_limit),
    remainingAttempts: row.remaining_attempts === null ? null : Number(row.remaining_attempts),
    exhaustionAction: row.exhaustion_action,
  });
}
