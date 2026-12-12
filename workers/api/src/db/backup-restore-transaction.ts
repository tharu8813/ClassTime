import { z } from 'zod';
import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { ApiError } from '../errors.ts';
import type { DbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';

export type ReviewRestoreJob = {
  environmentId: string;
  jobId: string;
  backupId: string;
  sourceWorkspaceId: string;
  targetBillingAccountId: string;
};
const Complete = z.strictObject({ status: z.literal('complete'), workspaceId: Uuid });

export async function runReviewEmptyArchiveRestore(ctx: DbContext, job: ReviewRestoreJob, plan?: {
  archiveSha256: string;
  workspace: Record<string, unknown>;
}) {
  const raw = await privilegedDb(ctx).rpc<unknown>('review_restore_empty_archive', {
    p_actor_id: ctx.actorId,
    p_session_id: ctx.sessionId,
    p_environment_id: job.environmentId,
    p_job_id: job.jobId,
    p_backup_id: job.backupId,
    p_source_workspace_id: job.sourceWorkspaceId,
    p_billing_account_id: job.targetBillingAccountId,
    p_archive_sha256: plan?.archiveSha256 ?? null,
    p_workspace: plan?.workspace ?? null,
  }, { schema: 'api', readOnly: plan === undefined });
  const complete = Complete.safeParse(raw);
  if (complete.success && complete.data.workspaceId !== job.sourceWorkspaceId) return complete.data.workspaceId;
  const status = raw && typeof raw === 'object' && 'status' in raw ? raw.status : undefined;
  if (status === 'missing' && !plan) return null;
  if (status === 'denied') throw new ApiError('not_found');
  if (status === 'invalid' || status === 'conflict') throw new ApiError('state_conflict');
  throw new ApiError('upstream_unavailable');
}

const ReceiptCount = z.int().min(0).max(20000);
const ReceiptCounts = z.strictObject({
  workspaces: z.literal(1), storage_objects: z.int().min(1).max(10),
  lessons: ReceiptCount, problems: ReceiptCount, problem_project_nodes: ReceiptCount,
  problem_tests: ReceiptCount, workspace_libraries: ReceiptCount, problem_libraries: ReceiptCount,
  problem_private_materials: ReceiptCount, storage_object_dependencies: ReceiptCount,
  publication_snapshots: ReceiptCount, publication_snapshot_problems: ReceiptCount,
  publications: ReceiptCount, enrollments: ReceiptCount, student_progress: ReceiptCount,
  student_code_versions: ReceiptCount, problem_attempts: ReceiptCount, submissions: ReceiptCount,
  grading_runs: ReceiptCount, grading_test_results: ReceiptCount, grades: ReceiptCount,
  student_feedback: ReceiptCount, resubmission_requests: ReceiptCount, problem_deadlines: ReceiptCount,
  enrollment_problem_visibility: ReceiptCount, classroom_announcements: ReceiptCount,
  workspace_versions: ReceiptCount,
});
const HistoricalComplete = z.strictObject({
  status: z.literal('complete'), jobId: Uuid, workspaceId: Uuid,
  completedAt: z.iso.datetime({ offset: true }), relationCounts: ReceiptCounts, canRestore: z.literal(false),
});

/** Internal review-only receipt lookup. No plan, write token or R2 dependency.
 * A missing receipt is not proof that a write is safe to retry. */
export async function readReviewArchiveRestoreReceipt(ctx: DbContext, job: ReviewRestoreJob) {
  if ([job.environmentId, job.jobId, job.backupId, job.sourceWorkspaceId, job.targetBillingAccountId]
    .some(id => !Uuid.safeParse(id).success || id !== id.toLowerCase()))
    throw new ApiError('state_conflict');
  const raw = await privilegedDb(ctx).rpc<unknown>('review_read_archive_restore_receipt', {
    p_actor_id: ctx.actorId,
    p_session_id: ctx.sessionId,
    p_environment_id: job.environmentId,
    p_job_id: job.jobId,
    p_backup_id: job.backupId,
    p_source_workspace_id: job.sourceWorkspaceId,
    p_billing_account_id: job.targetBillingAccountId,
  }, { schema: 'api', readOnly: true });
  const complete = HistoricalComplete.safeParse(raw);
  if (complete.success) {
    if (complete.data.jobId !== job.jobId || complete.data.workspaceId === job.sourceWorkspaceId ||
      complete.data.workspaceId === job.jobId || complete.data.workspaceId === job.backupId ||
      complete.data.workspaceId === job.targetBillingAccountId ||
      complete.data.workspaceId !== complete.data.workspaceId.toLowerCase())
      throw new ApiError('state_conflict');
    return complete.data;
  }
  if (z.strictObject({status:z.literal('missing')}).safeParse(raw).success) return null;
  if (z.strictObject({status:z.literal('denied')}).safeParse(raw).success) throw new ApiError('not_found');
  if (z.strictObject({status:z.literal('conflict')}).safeParse(raw).success) throw new ApiError('state_conflict');
  throw new ApiError('upstream_unavailable');
}
