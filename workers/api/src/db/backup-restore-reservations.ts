import { z } from 'zod';
import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { ApiError } from '../errors.ts';
import type { ReviewRestoreJob } from './backup-restore-transaction.ts';
import type { DbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';

const Held = z.strictObject({
  status: z.literal('held'),
  targetWorkspaceId: Uuid,
  reservedBytes: z.string().regex(/^[0-9]+$/),
});
export type ReviewRestoreReservationPlan = {
  workspaceId: string;
  archiveSha256: string;
  relationSha256: string;
  targetIds: string[];
  accountIds: string[];
  objects: Array<{ object_key: string; request_id: string; sha256: string; size_bytes: string; purpose: string }>;
};

export async function reserveReviewArchiveRestore(ctx: DbContext, job: ReviewRestoreJob, plan?: ReviewRestoreReservationPlan) {
  const raw = await privilegedDb(ctx).rpc<unknown>('review_reserve_archive_restore', {
    p_actor_id: ctx.actorId,
    p_session_id: ctx.sessionId,
    p_environment_id: job.environmentId,
    p_job_id: job.jobId,
    p_backup_id: job.backupId,
    p_source_workspace_id: job.sourceWorkspaceId,
    p_billing_account_id: job.targetBillingAccountId,
    p_plan: plan ?? null,
  }, { schema: 'api', readOnly: plan === undefined });
  const held = Held.safeParse(raw);
  if (held.success && held.data.targetWorkspaceId !== job.sourceWorkspaceId) return held.data;
  const status = raw && typeof raw === 'object' && 'status' in raw ? raw.status : undefined;
  if (status === 'missing' && !plan) return null;
  if (status === 'denied') throw new ApiError('not_found');
  if (status === 'quota') throw new ApiError('quota_exceeded');
  if (status === 'invalid' || status === 'conflict') throw new ApiError('state_conflict');
  throw new ApiError('upstream_unavailable');
}
