import { z } from 'zod';
import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { ApiError } from '../errors.ts';
import { buildStorageObjectKey } from '../storage/keys.ts';
import type { SystemDbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';

const Claimed = z.strictObject({
  status: z.literal('claimed'),
  objectKey: z.string(),
  workspaceId: Uuid,
  requestId: Uuid,
  writeToken: Uuid,
});
const Done = z.strictObject({ status: z.enum(['ineligible', 'absent', 'removed', 'foreign']) });
export type ReviewBackupCleanupResult = 'absent' | 'removed' | 'foreign';

export async function listReviewExpiredArchiveJobs(ctx: SystemDbContext, environmentId: string) {
  const result = await privilegedDb(ctx).rpc<unknown>('review_expired_backup_archive_jobs', {
    p_environment_id: environmentId, p_limit: 25,
  }, { schema: 'api', readOnly: true });
  const ids = z.array(Uuid).max(25).safeParse(result);
  if (!ids.success) throw new ApiError('upstream_unavailable');
  return ids.data;
}

export async function runReviewBackupArchiveCleanup(
  ctx: SystemDbContext, input: { environmentId: string; jobId: string }, result: ReviewBackupCleanupResult | null,
) {
  const raw = await privilegedDb(ctx).rpc<unknown>('review_backup_archive_cleanup', {
    p_environment_id: input.environmentId, p_job_id: input.jobId, p_result: result,
  }, { schema: 'api', readOnly: false });
  const done = Done.safeParse(raw);
  if (done.success) return done.data;
  const claim = Claimed.safeParse(raw);
  if (result === null && claim.success && claim.data.objectKey === buildStorageObjectKey({
    purpose: 'backup', workspaceId: claim.data.workspaceId, objectUuid: claim.data.requestId,
  })) return claim.data;
  if (raw && typeof raw === 'object' && 'status' in raw && raw.status === 'conflict') throw new ApiError('state_conflict');
  throw new ApiError('upstream_unavailable');
}
