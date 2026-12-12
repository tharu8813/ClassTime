import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { reserveReviewArchiveRestore } from '../db/backup-restore-reservations.ts';
import type { ReviewRestoreJob } from '../db/backup-restore-transaction.ts';
import type { DbContext } from '../db/context.ts';
import type { ReviewBackupKeyring } from './backup-archive-encryption.ts';
import { prepareCatalogReviewArchiveRestorePreflight } from './backup-catalog-restore-preflight.ts';
import { invalidBackupSource } from './backup-draft-source.ts';

/** Review-only quota and namespace hold. R2 objects and the workspace remain
 * uncreated until the hold is connected to the restore staging transaction. */
export async function reserveReviewRestoreObjects(
  ctx: DbContext, request: Omit<ReviewRestoreJob, 'environmentId'>,
  deps: { keyring: ReviewBackupKeyring; bucket: Pick<R2Bucket, 'get' | 'head'> },
  allocate?: () => string,
) {
  const job = { ...request, environmentId: deps.keyring.environmentId };
  if (Object.values(job).some(id => !Uuid.safeParse(id).success || id !== id.toLowerCase())) return invalidBackupSource();
  let held = await reserveReviewArchiveRestore(ctx, job);
  if (!held) {
    const review = await prepareCatalogReviewArchiveRestorePreflight(ctx, request, deps, allocate);
    if (!review.relations || !review.relations.rows.storage_objects.length) return invalidBackupSource();
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(review.relations)));
    held = await reserveReviewArchiveRestore(ctx, job, {
      workspaceId: review.plan.targetWorkspaceId,
      archiveSha256: review.provenance.archiveSha256,
      relationSha256: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join(''),
      targetIds: review.plan.ids.map(entry => entry.targetId),
      accountIds: review.verifiedAccounts,
      objects: review.relations.rows.storage_objects,
    });
  }
  if (!held) return invalidBackupSource();
  return { targetWorkspaceId: held.targetWorkspaceId, reservedBytes: held.reservedBytes, canRestore: false as const };
}
