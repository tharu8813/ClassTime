import { claimReviewArchiveRestoreCleanup, finishReviewArchiveRestoreCleanup } from '../db/backup-restore-reservations.ts';
import type { SystemDbContext } from '../db/context.ts';
import { invalidBackupSource } from './backup-draft-source.ts';
import { verifyReviewStagedRestoreObject } from './backup-restore-reservations.ts';

/** Isolated review only. Requires exclusive control of the target namespace:
 * the R2 binding's DELETE is unconditional. Do not mount on hosted storage
 * until all external writers and the final transaction share that fence.
 * Never retry an uncertain DELETE or automatically release a claimed job. */
export async function compensateReviewRestoreObjects(
  ctx:SystemDbContext,scope:{environmentId:string;jobId:string},
  bucket:Pick<R2Bucket,'get'|'head'|'delete'>,
) {
  if (!ctx.isolatedDelete) return invalidBackupSource();
  const claim=await claimReviewArchiveRestoreCleanup(ctx,scope);
  if(claim.status!=='claimed')return {status:claim.status};
  const owns=(object:R2Object)=>object.customMetadata?.restoreJobId===scope.jobId &&
    object.customMetadata?.restoreWriteToken===claim.writeToken;
  // Inspect every key before removing anything. A foreign or corrupt object
  // quarantines the whole job; neither its bytes nor the hold are released.
  const present=new Set<string>();
  for(const row of claim.objects){
    const existing=await bucket.head(row.object_key);
    if(existing!==null){
      if(!owns(existing))return {status:'blocked_collision' as const};
      await verifyReviewStagedRestoreObject(bucket,row,scope.jobId,claim.writeToken);
      present.add(row.object_key);
    }
  }
  for(const row of claim.objects){
    if(!present.has(row.object_key))continue;
    const current=await bucket.head(row.object_key);
    if(current===null)continue;
    if(!owns(current))return invalidBackupSource();
    await verifyReviewStagedRestoreObject(bucket,row,scope.jobId,claim.writeToken);
    // No catch/finally settlement: a thrown DELETE reply may be uncertain.
    await ctx.isolatedDelete(bucket,row.object_key);
  }
  const absentKeys:string[]=[];
  for(const row of claim.objects){
    if(await bucket.head(row.object_key)!==null)return invalidBackupSource();
    absentKeys.push(row.object_key);
  }
  await finishReviewArchiveRestoreCleanup(ctx,scope,claim.cleanupToken,absentKeys);
  return {status:'complete' as const};
}
