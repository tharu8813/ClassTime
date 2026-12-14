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

/** Review-only transport for a freshly verified, frozen plan. This boundary
 * cannot verify JWT signatures or physical object bytes by itself. Do not
 * invoke it from an HTTP route or automatically retry ambiguous writes. */
export async function executeReviewArchiveRestore(ctx: DbContext, job: ReviewRestoreJob, evidence: {
  targetWorkspaceId: string; archiveSha256: string; relationSha256: string;
  writeToken: string; planText: string; verifiedObjects: unknown[];
}) {
  if ([job.environmentId, job.jobId, job.backupId, job.sourceWorkspaceId, job.targetBillingAccountId,
    evidence.targetWorkspaceId, evidence.writeToken].some(id => !Uuid.safeParse(id).success || id !== id.toLowerCase()) ||
    !/^[0-9a-f]{64}$/.test(evidence.archiveSha256) || !/^[0-9a-f]{64}$/.test(evidence.relationSha256) ||
    typeof evidence.planText !== 'string' || new TextEncoder().encode(evidence.planText).byteLength > 12000000 ||
    !Array.isArray(evidence.verifiedObjects) || evidence.verifiedObjects.length < 1 || evidence.verifiedObjects.length > 10 ||
    [job.sourceWorkspaceId, job.jobId, job.backupId, job.targetBillingAccountId].includes(evidence.targetWorkspaceId))
    throw new ApiError('state_conflict');
  const raw = await privilegedDb(ctx).rpc<unknown>('review_execute_archive_restore', {
    p_actor_id: ctx.actorId, p_session_id: ctx.sessionId,
    p_environment_id: job.environmentId, p_job_id: job.jobId,
    p_backup_id: job.backupId, p_source_workspace_id: job.sourceWorkspaceId,
    p_billing_account_id: job.targetBillingAccountId, p_target_workspace_id: evidence.targetWorkspaceId,
    p_archive_sha256: evidence.archiveSha256, p_relation_sha256: evidence.relationSha256,
    p_write_token: evidence.writeToken, p_plan_text: evidence.planText,
    p_verified_objects: evidence.verifiedObjects,
  }, { schema: 'api', readOnly: false });
  const complete = HistoricalComplete.safeParse(raw);
  if (complete.success) {
    if (complete.data.jobId !== job.jobId || complete.data.workspaceId !== evidence.targetWorkspaceId)
      throw new ApiError('state_conflict');
    return complete.data;
  }
  if (z.strictObject({status:z.literal('denied')}).safeParse(raw).success) throw new ApiError('not_found');
  if (z.strictObject({status:z.literal('quota')}).safeParse(raw).success) throw new ApiError('quota_exceeded');
  if (z.strictObject({status:z.enum(['invalid','conflict'])}).safeParse(raw).success) throw new ApiError('state_conflict');
  throw new ApiError('upstream_unavailable');
}
