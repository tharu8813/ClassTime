import { ApiError } from '../errors.ts';
import type { DbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';

export interface ManualGradeRow {
  id: number | string;
  submission_id: string;
  grading_run_id: string | null;
  source: 'manual' | 'verified_run';
  recorded_by: string;
  score: number | string;
  max_points: number | string;
  passed: boolean;
  reason: string;
  recorded_at: string;
}

export interface StudentFeedbackRow {
  id: string;
  submission_id: string;
  author_id: string;
  body: string;
  file_path: string | null;
  line_start: number | null;
  line_end: number | null;
  created_at: string;
}

export interface ResubmissionRequestRow {
  id: string;
  submission_id: string;
  requested_by: string;
  message: string;
  requested_at: string;
  expires_at: string | null;
  fulfilled_by: string | null;
  closed_at: string | null;
}

interface GradingRunInput {
    workspaceId: string;
    submissionId: string;
    requestId: string;
    outcome: 'completed' | 'failed';
    score: number | null;
    passed: boolean | null;
    engineVersion: string;
    detailsRequestId: string | null;
    tests: readonly Record<string, unknown>[];
    recordAsOfficialGrade: boolean;
}

export async function recordGradingRun(ctx: DbContext, input: GradingRunInput): Promise<Record<string, unknown>> {
  const res = await privilegedDb(ctx).rpc<Record<string, unknown>>(
    'record_grading_run',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: input.workspaceId,
      p_submission_id: input.submissionId,
      p_request_id: input.requestId,
      p_outcome: input.outcome,
      p_score: input.score,
      p_passed: input.passed,
      p_engine_version: input.engineVersion,
      p_details_request_id: input.detailsRequestId,
      p_tests_json: input.tests,
      p_record_official_grade: input.recordAsOfficialGrade,
    },
    { schema: 'api', readOnly: false },
  );
  if (!res || typeof res !== 'object') {
    throw new Error('record_grading_run returned no object');
  }
  return res;
}

/** Review-only: transactional receipt and revision, without Worker Cache. */
export async function recordReviewGradingRun(ctx: DbContext, input: GradingRunInput & { expectedRevision: string }): Promise<Record<string, unknown>> {
  const res = await privilegedDb(ctx).rpc<{ status: string; result?: Record<string, unknown> }>(
    'review_record_grading_run',
    {
      p_actor_id: ctx.actorId,
      p_session_id: ctx.sessionId,
      p_workspace_id: input.workspaceId,
      p_submission_id: input.submissionId,
      p_request_id: input.requestId,
      p_outcome: input.outcome,
      p_score: input.score,
      p_passed: input.passed,
      p_engine_version: input.engineVersion,
      p_details_request_id: input.detailsRequestId,
      p_tests_json: input.tests,
      p_record_official_grade: input.recordAsOfficialGrade,
      p_expected_revision: input.expectedRevision,
    },
    { schema: 'api', readOnly: false },
  );
  if (res?.status === 'denied') throw new ApiError('not_found');
  if (res?.status === 'conflict') throw new ApiError('idempotency_conflict');
  if (res?.status === 'stale') throw new ApiError('revision_conflict');
  if (res?.status === 'invalid') throw new ApiError('invalid_request');
  if ((res?.status !== 'created' && res?.status !== 'replayed') || !res.result ||
    res.result['replayed'] !== (res.status === 'replayed')) throw new ApiError('upstream_unavailable');
  return res.result;
}

export async function recordManualGrade(ctx: DbContext, input: {
    workspaceId: string;
    submissionId: string;
    score: number;
    passed: boolean;
    reason: string;
  },
): Promise<ManualGradeRow> {
  const rows = await privilegedDb(ctx).rpc<ManualGradeRow[]>(
    'record_manual_grade',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: input.workspaceId,
      p_submission_id: input.submissionId,
      p_score: input.score,
      p_passed: input.passed,
      p_reason: input.reason,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('record_manual_grade returned no row');
  }
  return rows[0]!;
}

/** Review-only: authoritative DB receipt, never a Worker Cache replay. */
export async function recordReviewManualGrade(ctx: DbContext, input: {
    workspaceId: string;
    submissionId: string;
    requestId: string;
    expectedRevision: string;
    score: number;
    passed: boolean;
    reason: string;
  },
): Promise<{ row: ManualGradeRow; replayed: boolean }> {
  const result = await privilegedDb(ctx).rpc<{ status: string; grade?: ManualGradeRow }>(
    'review_record_manual_grade',
    {
      p_actor_id: ctx.actorId,
      p_session_id: ctx.sessionId,
      p_workspace_id: input.workspaceId,
      p_submission_id: input.submissionId,
      p_request_id: input.requestId,
      p_expected_revision: input.expectedRevision,
      p_score: input.score,
      p_passed: input.passed,
      p_reason: input.reason,
    },
    { schema: 'api', readOnly: false },
  );
  if (result?.status === 'denied') throw new ApiError('not_found');
  if (result?.status === 'conflict') throw new ApiError('idempotency_conflict');
  if (result?.status === 'stale') throw new ApiError('revision_conflict');
  if (result?.status === 'invalid') throw new ApiError('invalid_request');
  if ((result?.status !== 'created' && result?.status !== 'replayed') || !result.grade) {
    throw new ApiError('upstream_unavailable');
  }
  return { row: result.grade, replayed: result.status === 'replayed' };
}

export async function createStudentFeedback(ctx: DbContext, input: {
    workspaceId: string;
    submissionId: string;
    body: string;
    filePath: string | null;
    lineStart: number | null;
    lineEnd: number | null;
  },
): Promise<StudentFeedbackRow> {
  const rows = await privilegedDb(ctx).rpc<StudentFeedbackRow[]>(
    'create_student_feedback',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: input.workspaceId,
      p_submission_id: input.submissionId,
      p_body: input.body,
      p_file_path: input.filePath,
      p_line_start: input.lineStart,
      p_line_end: input.lineEnd,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('create_student_feedback returned no row');
  }
  return rows[0]!;
}

export async function createResubmissionRequest(ctx: DbContext, input: {
    workspaceId: string;
    submissionId: string;
    message: string;
    expiresAt: string | null;
  },
): Promise<ResubmissionRequestRow> {
  const rows = await privilegedDb(ctx).rpc<ResubmissionRequestRow[]>(
    'create_resubmission_request',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: input.workspaceId,
      p_submission_id: input.submissionId,
      p_message: input.message,
      p_expires_at: input.expiresAt,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('create_resubmission_request returned no row');
  }
  return rows[0]!;
}

export async function closeResubmissionRequest(ctx: DbContext, workspaceId: string, submissionId: string, requestId: string): Promise<ResubmissionRequestRow> {
  const rows = await privilegedDb(ctx).rpc<ResubmissionRequestRow[]>(
    'close_resubmission_request',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: workspaceId,
      p_submission_id: submissionId,
      p_request_id: requestId,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('close_resubmission_request returned no row');
  }
  return rows[0]!;
}

export async function getWorkspaceGradebook(ctx: DbContext, workspaceId: string): Promise<Record<string, unknown>> {
  const res = await privilegedDb(ctx).rpc<Record<string, unknown>>(
    'get_workspace_gradebook',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: workspaceId,
    },
    { schema: 'api', readOnly: true },
  );
  if (!res || typeof res !== 'object') {
    throw new Error('get_workspace_gradebook returned no object');
  }
  return res;
}
