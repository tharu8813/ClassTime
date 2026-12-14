import { beginReviewArchiveRestorePut, claimReviewArchiveRestoreWrite, settleReviewArchiveRestorePut } from '../db/backup-restore-reservations.ts';
import type { ReviewRestoreJob } from '../db/backup-restore-transaction.ts';
import type { DbContext } from '../db/context.ts';
import type { ReviewBackupKeyring } from './backup-archive-encryption.ts';
import { invalidBackupSource } from './backup-draft-source.ts';
import { prepareReviewRestoreWriteClaim, verifyReviewStagedRestoreObject } from './backup-restore-reservations.ts';

/** Disposable-review staging only. Never mount on HTTP or schedule it.
 * A claimed hold remains charged even after expiry; do not delete or release
 * anything on failure. Future compensation needs a proven write-drain gate
 * before releasing the namespace, especially after an uncertain PUT result. */
export async function stageReviewRestoreObjects(
  ctx: DbContext, request: Omit<ReviewRestoreJob,'environmentId'>,
  deps: {keyring:ReviewBackupKeyring;bucket:Pick<R2Bucket,'get'|'head'|'put'>},
) {
  const job={...request,environmentId:deps.keyring.environmentId};
  const review=await prepareReviewRestoreWriteClaim(ctx,request,{...deps,allowOwnedTargets:true});
  const {writeClaim, targetObjects}=review;
  if(!targetObjects||targetObjects.length<1||targetObjects.length>10)return invalidBackupSource();
  async function recheck(){
    const current=await claimReviewArchiveRestoreWrite(ctx,job,writeClaim);
    if(current.writeToken!==writeClaim.writeToken)return invalidBackupSource();
  }
  const metadata={restoreJobId:job.jobId,restoreWriteToken:writeClaim.writeToken};
  let created=0;
  for(const object of targetObjects){
    const existing=await deps.bucket.head(object.object_key);
    if(existing===null){
      // Revalidate immediately before each conditional create. No overwrite
      // even if another invocation creates the key between HEAD and PUT.
      const attemptId=crypto.randomUUID();
      await beginReviewArchiveRestorePut(ctx,job,writeClaim,attemptId,object.object_key);
      // A thrown or lost PUT reply remains unsettled, even if later retries
      // find the expected bytes. Do not acknowledge in a catch/finally.
      const result=await deps.bucket.put(object.object_key,object.bytes,{
        onlyIf:new Headers({'If-None-Match':'*'}),customMetadata:metadata,
        sha256:object.sha256,
      });
      await settleReviewArchiveRestorePut(ctx,job,writeClaim,attemptId,result===null?'condition_failed':'created');
      if(result!==null)created++;
    }else if(existing.customMetadata?.restoreJobId!==job.jobId ||
      existing.customMetadata?.restoreWriteToken!==writeClaim.writeToken){
      return invalidBackupSource();
    }
    // A null conditional PUT result is not success by itself. Accept only
    // an object with this job's token and the exact expected bytes.
    await verifyReviewStagedRestoreObject(deps.bucket,object,job.jobId,writeClaim.writeToken);
  }
  // Reinspect all objects and current DB evidence before reporting staging
  // complete. This is not a durable commit or a restoration authorization.
  for(const object of targetObjects)
    await verifyReviewStagedRestoreObject(deps.bucket,object,job.jobId,writeClaim.writeToken);
  await recheck();
  return {targetWorkspaceId:writeClaim.targetWorkspaceId,stagedObjectCount:targetObjects.length,
    createdObjectCount:created,reusedObjectCount:targetObjects.length-created,canRestore:false as const};
}
