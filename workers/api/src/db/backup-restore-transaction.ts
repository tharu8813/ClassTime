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
