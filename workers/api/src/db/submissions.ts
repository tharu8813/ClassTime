import type { DbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';

export interface SubmitRow {
  replayed: boolean;
  id: string;
  problem_id: string;
  snapshot_id: string;
  submitted_at: string;
  submission_order: number | string;
  manifest_request_id: string;
  official_grade_id: number | string | null;
  official_score: number | string | null;
  official_max_points: number | string | null;
  official_passed: boolean | null;
  official_source: 'manual' | 'verified_run' | null;
  official_recorded_at: string | null;
}

export interface MySubmissionRow {
  id: string;
  problem_id: string;
  snapshot_id: string;
  submitted_at: string;
  submission_order: number | string;
  manifest_request_id: string;
  official_grade_id: number | string | null;
  official_score: number | string | null;
  official_max_points: number | string | null;
  official_passed: boolean | null;
  official_source: 'manual' | 'verified_run' | null;
  official_recorded_at: string | null;
  feedback_count: number | string;
  has_open_resubmission_request: boolean;
}

export interface WorkspaceSubmissionRow {
  enrollment_id: string;
  student_id: string;
  student_display_name: string;
  problem_id: string;
  submission_id: string | null;
  snapshot_id: string;
  submitted_at: string | null;
  submission_order: number | string | null;
  status: 'unsubmitted' | 'submitted' | 'pending_grading' | 'graded';
  official_score: number | string | null;
  max_points: number | string;
  official_passed: boolean | null;
  has_open_resubmission_request: boolean;
  is_late: boolean;
  feedback_count: number | string;
  /** Keyset of the chosen sort (decimal strings, text and id), returned as the next-page cursor. */
  sort_k1: string;
  sort_text: string;
  sort_k2: string;
  sort_k3: string;
  sort_id: string;
}

export interface SubmissionManifestRefRow {
  submission_id: string;
  manifest_request_id: string;
  manifest_sha256: string;
  size_bytes: number | string;
  snapshot_id: string;
  problem_id: string;
  enrollment_id: string;
}

export async function submitSolution(ctx: DbContext, input: {
    enrollmentId: string;
    problemId: string;
    snapshotId: string;
    requestId: string;
    manifestRequestId: string;
    sha256: string;
    sizeBytes: number;
    childRequestIds: string[] | null;
  },
): Promise<SubmitRow> {
  const rows = await privilegedDb(ctx).rpc<SubmitRow[]>(
    'submit',
    {
      p_actor_id: ctx.actorId,
      p_enrollment_id: input.enrollmentId,
      p_problem_id: input.problemId,
      p_snapshot_id: input.snapshotId,
      p_request_id: input.requestId,
      p_manifest_request_id: input.manifestRequestId,
      p_sha256: input.sha256,
      p_size_bytes: input.sizeBytes,
      p_child_request_ids: input.childRequestIds,
    },
    { schema: 'api', readOnly: false },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('submit returned no row');
  }
  return rows[0]!;
}

export async function listMySubmissions(ctx: DbContext, input: {
    enrollmentId: string;
    problemId?: string | undefined;
    limit: number;
    cursorOrder?: number | undefined;
  },
): Promise<MySubmissionRow[]> {
  return privilegedDb(ctx).rpc<MySubmissionRow[]>(
    'list_my_submissions',
    {
      p_actor_id: ctx.actorId,
      p_enrollment_id: input.enrollmentId,
      p_problem_id: input.problemId ?? null,
      p_limit: input.limit,
      p_cursor_order: input.cursorOrder ?? null,
    },
    { schema: 'api', readOnly: true },
  );
}

export async function getMySubmission(ctx: DbContext, enrollmentId: string, submissionId: string): Promise<Record<string, unknown> | null> {
  return privilegedDb(ctx).rpc<Record<string, unknown> | null>(
    'get_my_submission',
    {
      p_actor_id: ctx.actorId,
      p_enrollment_id: enrollmentId,
      p_submission_id: submissionId,
    },
    { schema: 'api', readOnly: true },
  );
}

export async function listWorkspaceSubmissions(ctx: DbContext, input: {
    workspaceId: string;
    problemId?: string | undefined;
    enrollmentId?: string | undefined;
    status?: string | undefined;
    search?: string | undefined;
    sort?: string | undefined;
    limit: number;
    cursor?: { k1: string; t: string; k2: string; k3: string; id: string } | undefined;
  },
): Promise<WorkspaceSubmissionRow[]> {
  return privilegedDb(ctx).rpc<WorkspaceSubmissionRow[]>(
    'list_workspace_submissions',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: input.workspaceId,
      p_problem_id: input.problemId ?? null,
      p_enrollment_id: input.enrollmentId ?? null,
      p_status: input.status ?? null,
      p_search: input.search ?? null,
      p_sort: input.sort ?? 'submitted_desc',
      p_limit: input.limit,
      p_cursor_k1: input.cursor?.k1 ?? null,
      p_cursor_text: input.cursor?.t ?? null,
      p_cursor_k2: input.cursor?.k2 ?? null,
      p_cursor_k3: input.cursor?.k3 ?? null,
      p_cursor_id: input.cursor?.id ?? null,
    },
    { schema: 'api', readOnly: true },
  );
}

export async function getWorkspaceSubmissionDetail(ctx: DbContext, workspaceId: string, submissionId: string): Promise<Record<string, unknown> | null> {
  return privilegedDb(ctx).rpc<Record<string, unknown> | null>(
    'get_workspace_submission_detail',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: workspaceId,
      p_submission_id: submissionId,
    },
    { schema: 'api', readOnly: true },
  );
}

export async function getReviewWorkspaceSubmissionDetail(ctx: DbContext, workspaceId: string, submissionId: string): Promise<Record<string, unknown> | null> {
  return privilegedDb(ctx).rpc<Record<string, unknown> | null>(
    'review_get_workspace_submission_detail',
    { p_actor_id: ctx.actorId, p_session_id: ctx.sessionId, p_workspace_id: workspaceId, p_submission_id: submissionId },
    { schema: 'api', readOnly: true },
  );
}

export async function getWorkspaceSubmissionManifest(ctx: DbContext, workspaceId: string, submissionId: string): Promise<SubmissionManifestRefRow | null> {
  const rows = await privilegedDb(ctx).rpc<SubmissionManifestRefRow[]>(
    'get_workspace_submission_manifest',
    {
      p_actor_id: ctx.actorId,
      p_workspace_id: workspaceId,
      p_submission_id: submissionId,
    },
    { schema: 'api', readOnly: true },
  );
  return Array.isArray(rows) && rows.length > 0 ? rows[0]! : null;
}
