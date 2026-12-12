import { prepareReviewArchiveRestoreCommit } from '../db/backup-restore-reservations.ts';
import type { ReviewRestoreJob } from '../db/backup-restore-transaction.ts';
import type { DbContext } from '../db/context.ts';
import type { ReviewBackupKeyring } from './backup-archive-encryption.ts';
import { invalidBackupSource } from './backup-draft-source.ts';
import { prepareReviewRestoreWriteClaim, verifyReviewStagedRestoreObject } from './backup-restore-reservations.ts';

/** Review-only finalization preparation. Re-read every staged object's actual
 * bytes, then atomically freeze writes only when every PUT has settled and
 * every held key has a definitive creation record. No user-visible commit.
 * A lost preparation response is not an instruction to execute a transfer. */
export async function prepareReviewRestoreRegistryTransfer(
  ctx:DbContext,request:Omit<ReviewRestoreJob,'environmentId'>,
  deps:{keyring:ReviewBackupKeyring;bucket:Pick<R2Bucket,'get'|'head'>},
) {
  const review=await prepareReviewRestoreWriteClaim(ctx,request,{...deps,allowOwnedTargets:true});
  if(!review.relations||!review.targetObjects||!review.targetObjects.length)return invalidBackupSource();
  for(const row of review.targetObjects)
    await verifyReviewStagedRestoreObject(deps.bucket,row,request.jobId,review.writeClaim.writeToken);
  const receipt=await prepareReviewArchiveRestoreCommit(ctx,{...request,environmentId:deps.keyring.environmentId},
    review.writeClaim,review.relations.rows.storage_objects);
  return {receipt,writeClaim:review.writeClaim,relations:review.relations,canRestore:false as const};
}
