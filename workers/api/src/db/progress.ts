import type { DbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';

export interface EnrollmentProgressRow {
  problem_id: string;
  snapshot_id: string;
  state: 'not_started' | 'in_progress' | 'locally_passed' | 'completed';
  draft_revision: number | string | null;
  draft_object_request_id: string | null;
  draft_sha256: string | null;
  draft_size_bytes: number | string | null;
  active_seconds: number | string;
  attempt_limit: number;
  exhaustion_action: 'auto' | 'manual' | 'practice';
  attempts: number | string;
  counted_attempts: number | string;
  updated_at: string | null;
}

export interface StudentProgressDetailRow extends EnrollmentProgressRow {
  enrollment_id: string;
  workspace_id: string;
}

export interface UpsertStudentProgressRow {
  conflict: boolean;
  enrollment_id: string;
  problem_id: string;
  snapshot_id: string;
  state: 'not_started' | 'in_progress' | 'locally_passed' | 'completed';
  draft_revision: number | string;
  draft_object_request_id: string | null;
  draft_sha256: string | null;
  draft_size_bytes: number | string | null;
  active_seconds: number | string;
  updated_at: string;
}

export interface StudentCodeVersionRow {
  id: string;
  snapshot_id: string;
  draft_revision: number | string;
  object_request_id: string;
  sha256: string;
  size_bytes: number | string;
  created_at: string;
  retain_until: string;
}

export interface ProblemAttemptRow {
  replayed: boolean;
  id: string;
  problem_id: string;
  snapshot_id: string;
  outcome: 'passed' | 'failed' | 'compile_error' | 'runtime_error' | 'validation_error' | 'cancelled';
  counted: boolean;
  practice: boolean;
  reported_score: number | string | null;
  duration_ms: number | string | null;
  recorded_at: string;
  counted_attempts: number | string;
  attempt_limit: number;
  remaining_attempts: number | null;
  exhaustion_action: 'auto' | 'manual' | 'practice';
}

export async function listEnrollmentProgress(ctx: DbContext, enrollmentId: string): Promise<EnrollmentProgressRow[]> {
  return privilegedDb(ctx).rpc<EnrollmentProgressRow[]>(
    'list_enrollment_progress',
    {
      p_actor_id: ctx.actorId,
      p_enrollment_id: enrollmentId,
    },
    { schema: 'api', readOnly: true },
  );
}

export async function getStudentProgress(ctx: DbContext, enrollmentId: string, problemId: string): Promise<StudentProgressDetailRow | null> {
  const rows = await privilegedDb(ctx).rpc<StudentProgressDetailRow[]>(
    'get_student_progress',
    {
      p_actor_id: ctx.actorId,
      p_enrollment_id: enrollmentId,
      p_problem_id: problemId,
    },
    { schema: 'api', readOnly: true },
  );
  return Array.isArray(rows) && rows.length > 0 ? rows[0]! : null;
}

export async function upsertStudentProgress(ctx: DbContext, input: {
    enrollmentId: string;
    problemId: string;
    snapshotId: string;
    expectedRevision: number | null;
    state: string;
    activeSeconds: number;
    draftObjectRequestId: string | null;
    childRequestIds: string[] | null;
    recordVersion: boolean;
  },
): Promise<UpsertStudentProgressRow> {
  const rows = await privilegedDb(ctx).rpc<UpsertStudentProgressRow[]>(
    'upsert_student_progress',
    {
      p_actor_id: ctx.actorId,
      p_enrollment_id: input.enrollmentId,
      p_problem_id: input.problemId,
      p_snapshot_id: input.snapshotId,
      p_expected_revision: input.expectedRevision,
      p_state: input.state,
      p_active_seconds: input.activeSeconds,
      p_draft_object_request_id: input.draftObjectRequestId,
      p_child_request_ids: input.childRequestIds,
      p_record_version: input.recordVersion,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('upsert_student_progress returned no row');
  }
  return rows[0]!;
}

export async function listStudentCodeVersions(ctx: DbContext, input: {
    enrollmentId: string;
    problemId: string;
    limit: number;
    cursorCreatedAt?: string | undefined;
    cursorId?: string | undefined;
  },
): Promise<StudentCodeVersionRow[]> {
  return privilegedDb(ctx).rpc<StudentCodeVersionRow[]>(
    'list_student_code_versions',
    {
      p_actor_id: ctx.actorId,
      p_enrollment_id: input.enrollmentId,
      p_problem_id: input.problemId,
      p_limit: input.limit,
      p_cursor_created_at: input.cursorCreatedAt ?? null,
      p_cursor_id: input.cursorId ?? null,
    },
    { schema: 'api', readOnly: true },
  );
}

export async function recordProblemAttempt(ctx: DbContext, input: {
    enrollmentId: string;
    problemId: string;
    snapshotId: string;
    requestId: string;
    outcome: string;
    practice: boolean;
    reportedScore: number | null;
    durationMs: number | null;
  },
): Promise<ProblemAttemptRow> {
  const rows = await privilegedDb(ctx).rpc<ProblemAttemptRow[]>(
    'record_problem_attempt',
    {
      p_actor_id: ctx.actorId,
      p_enrollment_id: input.enrollmentId,
      p_problem_id: input.problemId,
      p_snapshot_id: input.snapshotId,
      p_request_id: input.requestId,
      p_outcome: input.outcome,
      p_practice: input.practice,
      p_reported_score: input.reportedScore,
      p_duration_ms: input.durationMs,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('record_problem_attempt returned no row');
  }
  return rows[0]!;
}
