import { ApiError } from '../errors.ts';
import { invalidBackupSource } from './backup-draft-source.ts';
import { prepareReviewRestoreTargetPreflight } from './backup-restore-target-preflight.ts';

/** Read-only integrated review. HEAD every planned target key, including
 * raw leaves, even when the DB registry reports no collision. The source
 * rewrite's ten-object bound keeps added HEAD calls bounded at ten.
 * No reservation, conditional write, quota guarantee or restoration. */
export async function prepareReviewRestoreStoragePreflight(
  bucket:Pick<R2Bucket,'get'|'head'>,
  workspaceId:string,raw:unknown,
  context:Parameters<typeof prepareReviewRestoreTargetPreflight>[3],
  readCurrent:Parameters<typeof prepareReviewRestoreTargetPreflight>[4],
  allocate?:()=>string,
  verifyExistingTarget?: (key:string, existing:R2Object)=>Promise<void>,
) {
  const previous=await prepareReviewRestoreTargetPreflight(bucket,workspaceId,raw,context,readCurrent,allocate);
  let checked=0;
  for(const object of previous.plan.objects){
    let existing:R2Object|null;
    try { existing=await bucket.head(object.targetKey); }
    catch { throw new ApiError('upstream_unavailable'); }
    // Ordinary preflight requires absence. Only the server-held staging
    // replay path can supply a verifier for an existing owned object.
    if(existing!==null){
      if(!verifyExistingTarget)return invalidBackupSource();
      await verifyExistingTarget(object.targetKey,existing);
    }
    checked++;
  }
  return {...previous,bucketPreflight:{checkedTargetKeyCount:checked,requiresConditionalCreate:true as const,
    requiresTransactionalRecheck:true as const},canRestore:false as const};
}
