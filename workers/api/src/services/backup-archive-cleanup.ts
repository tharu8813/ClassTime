import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { listReviewExpiredArchiveJobs, runReviewBackupArchiveCleanup, type ReviewBackupCleanupResult } from '../db/backup-archive-cleanup.ts';
import type { SystemDbContext } from '../db/context.ts';
import { invalidBackupSource } from './backup-draft-source.ts';

/** Single claim only. An interrupted cleanup remains quarantined. Generic retention still
 * handles sealed backups after its normal retention and deletion grace. */
export async function compensateReviewBackupArchive(
  ctx: SystemDbContext, input: { environmentId: string; jobId: string },
  bucket: Pick<R2Bucket, 'head' | 'delete'>,
) {
  if ([input.environmentId, input.jobId].some(id => !Uuid.safeParse(id).success || id !== id.toLowerCase())) {
    return invalidBackupSource();
  }
  if (!ctx.isolatedDelete) return invalidBackupSource();
  const claim = await runReviewBackupArchiveCleanup(ctx, input, null);
  if (claim.status !== 'claimed') return { status: claim.status };
  const object = await bucket.head(claim.objectKey);
  let result: ReviewBackupCleanupResult = 'absent';
  if (object) {
    result = 'foreign';
    if (object.customMetadata?.backupWriteToken === claim.writeToken) {
      await ctx.isolatedDelete(bucket, claim.objectKey);
      if (await bucket.head(claim.objectKey)) return invalidBackupSource();
      result = 'removed';
    }
  }
  const done = await runReviewBackupArchiveCleanup(ctx, input, result);
  return { status: done.status };
}

/** Example entry point for an explicit isolated maintenance run. */
export async function compensateExpiredReviewBackups(
  ctx: SystemDbContext, environmentId: string, bucket: Pick<R2Bucket, 'head' | 'delete'>,
) {
  if (!Uuid.safeParse(environmentId).success || environmentId !== environmentId.toLowerCase()) return invalidBackupSource();
  const jobs = await listReviewExpiredArchiveJobs(ctx, environmentId);
  const result = { attempted: jobs.length, completed: 0, failed: 0 };
  for (const jobId of jobs) {
    try {
      const outcome = await compensateReviewBackupArchive(ctx, { environmentId, jobId }, bucket);
      if (outcome.status !== 'ineligible') result.completed++;
    } catch {
      result.failed++;
    }
  }
  return result;
}
