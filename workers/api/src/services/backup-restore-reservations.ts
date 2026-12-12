import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { claimReviewArchiveRestoreWrite, readPreparedReviewArchiveRestore, reserveReviewArchiveRestore, type ReviewHeldRestorePlan } from '../db/backup-restore-reservations.ts';
import type { ReviewRestoreJob } from '../db/backup-restore-transaction.ts';
import type { DbContext } from '../db/context.ts';
import type { ReviewBackupKeyring } from './backup-archive-encryption.ts';
import { prepareCatalogReviewArchiveRestorePreflight } from './backup-catalog-restore-preflight.ts';
import { invalidBackupSource, verifyR2ObjectBytes } from './backup-draft-source.ts';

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

type Review = Awaited<ReturnType<typeof prepareCatalogReviewArchiveRestorePreflight>>;
type HeldObject = ReviewHeldRestorePlan['objects'][number];

/** Only a matching DB-owned job token and actual byte/hash evidence permit
 * replay. HEAD metadata alone is insufficient; inspect the same GET body. */
export async function verifyReviewStagedRestoreObject(bucket:Pick<R2Bucket,'get'>,
  row:Pick<HeldObject,'object_key'|'size_bytes'|'sha256'>, jobId:string, writeToken:string) {
  await verifyR2ObjectBytes({
    get:(async(key:string)=>{
      if(key!==row.object_key)return invalidBackupSource();
      const stored=await bucket.get(key);
      if(stored&&(stored.customMetadata?.restoreJobId!==jobId ||
        stored.customMetadata?.restoreWriteToken!==writeToken)){
        await stored.body.cancel();
        return invalidBackupSource();
      }
      return stored;
    }) as R2Bucket['get'],
  },{key:row.object_key,sizeBytes:Number(row.size_bytes),sha256:row.sha256});
}
function sameSequence(a:readonly string[],b:readonly string[]) {
  return a.length === b.length && a.every((id,i) => id === b[i]);
}
async function verifyHeldPlan(held:ReviewHeldRestorePlan,review:Review) {
  if (!review.relations || !review.targetObjects ||
      held.targetWorkspaceId !== review.plan.targetWorkspaceId ||
      held.archiveSha256 !== review.provenance.archiveSha256 ||
      held.reservedBytes !== review.storageQuota.requiredBytes ||
      !sameSequence(held.targetIds,review.plan.ids.map(entry => entry.targetId)) ||
      !sameSequence(held.accountIds,review.verifiedAccounts)) return invalidBackupSource();
  const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(review.relations)));
  const hash = Array.from(new Uint8Array(digest),byte => byte.toString(16).padStart(2,'0')).join('');
  if (hash !== held.relationSha256 || held.objects.length !== review.targetObjects.length) return invalidBackupSource();
  const expected = new Map(held.objects.map(o => [o.object_key,o]));
  for (const row of review.targetObjects) {
    const e = expected.get(row.object_key);
    if (!e || e.request_id !== row.request_id || e.purpose !== row.purpose ||
        e.billing_account_id !== row.billing_account_id || e.workspace_id !== row.workspace_id ||
        e.sha256 !== row.sha256 || e.size_bytes !== row.size_bytes) return invalidBackupSource();
    expected.delete(row.object_key);
  }
  if (expected.size) return invalidBackupSource();
}

/** Replay only the exact previously held allocation. Current permission,
 * catalog and target absence (or explicitly verified owned staging bytes)
 * are checked again. No R2 write, staging lease,
 * durable upload authority or extension of hold expiry is implied. */
export async function prepareHeldReviewRestoreObjects(
  ctx:DbContext, request:Omit<ReviewRestoreJob,'environmentId'>,
  deps:{keyring:ReviewBackupKeyring;bucket:Pick<R2Bucket,'get'|'head'>;allowOwnedTargets?:true},
) {
  const {review}=await rebuildHeldRestoreObjects(ctx,request,deps,false);
  return {...review,canRestore:false as const};
}

async function rebuildHeldRestoreObjects(
  ctx:DbContext,request:Omit<ReviewRestoreJob,'environmentId'>,
  deps:{keyring:ReviewBackupKeyring;bucket:Pick<R2Bucket,'get'|'head'>;allowOwnedTargets?:true},
  preparedOnly:boolean,
) {
  const job={...request,environmentId:deps.keyring.environmentId};
  if (Object.values(job).some(id=>!Uuid.safeParse(id).success||id!==id.toLowerCase())) return invalidBackupSource();
  const readHeld=preparedOnly?readPreparedReviewArchiveRestore:reserveReviewArchiveRestore;
  const held=await readHeld(ctx,job);
  if (!held) return invalidBackupSource();
  let cursor=0;
  const expected=new Map(held.objects.map(o=>[o.object_key,o]));
  const token=held.writeToken;
  const review=await prepareCatalogReviewArchiveRestorePreflight(ctx,request,{
    ...deps,includeTargetBytes:true,
    ...(deps.allowOwnedTargets&&token ? {
      async verifyExistingTarget(key:string,existing:R2Object){
        const row=expected.get(key);
        if(!row||existing.customMetadata?.restoreJobId!==job.jobId||
          existing.customMetadata?.restoreWriteToken!==token)return invalidBackupSource();
        await verifyReviewStagedRestoreObject(deps.bucket,row,job.jobId,token);
      },
    } : {}),
  },()=>{
    const id=held.targetIds[cursor++];
    if (!id) return invalidBackupSource();
    return id;
  });
  if (cursor!==held.targetIds.length) return invalidBackupSource();
  await verifyHeldPlan(held,review);
  // Re-read after all async verification; a release or revocation must fail.
  // This is still a point-in-time check, not a lock for a future PUT.
  const current=await readHeld(ctx,job);
  if (!current || (token!==null&&current.writeToken!==token)) return invalidBackupSource();
  await verifyHeldPlan(current,review);
  return {review,current};
}

/** Rebuild the exact frozen plan after process loss. Never call the claim,
 * stage, or prepare RPCs here; both snapshots must describe a prepared job. */
export async function rebuildPreparedReviewRestore(
  ctx:DbContext,request:Omit<ReviewRestoreJob,'environmentId'>,
  deps:{keyring:ReviewBackupKeyring;bucket:Pick<R2Bucket,'get'|'head'>},
) {
  const {review,current}=await rebuildHeldRestoreObjects(ctx,request,{...deps,allowOwnedTargets:true},true);
  if(!review.relations||!current.writeToken)return invalidBackupSource();
  return {
    receipt:{status:'prepared' as const,jobId:request.jobId,targetWorkspaceId:current.targetWorkspaceId},
    writeClaim:{status:'claimed' as const,jobId:request.jobId,targetWorkspaceId:current.targetWorkspaceId,
      writeToken:current.writeToken,relationSha256:current.relationSha256,archiveSha256:current.archiveSha256},
    relations:review.relations,canRestore:false as const,
  };
}

/** Review-only transition into write intent. Recompute the exact held payload
 * before claiming; no R2 PUT or workspace creation occurs here. The claim
 * must not be exposed to clients or treated as a future write lease. */
export async function prepareReviewRestoreWriteClaim(
  ctx:DbContext, request:Omit<ReviewRestoreJob,'environmentId'>,
  deps:{keyring:ReviewBackupKeyring;bucket:Pick<R2Bucket,'get'|'head'>;allowOwnedTargets?:true},
) {
  const review=await prepareHeldReviewRestoreObjects(ctx,request,deps);
  if (!review.relations || !review.targetObjects) return invalidBackupSource();
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(review.relations)));
  const relationSha256=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
  const claim=await claimReviewArchiveRestoreWrite(ctx,{...request,environmentId:deps.keyring.environmentId},{
    targetWorkspaceId:review.plan.targetWorkspaceId,
    relationSha256,archiveSha256:review.provenance.archiveSha256,
  });
  return {...review,writeClaim:claim,canRestore:false as const};
}
