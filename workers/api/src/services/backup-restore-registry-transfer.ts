import { prepareReviewArchiveRestoreCommit } from '../db/backup-restore-reservations.ts';
import { executeReviewArchiveRestore, readReviewArchiveRestoreReceipt, type ReviewRestoreJob } from '../db/backup-restore-transaction.ts';
import { ApiError } from '../errors.ts';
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

/** Verify the signed token again, not merely the identity captured at route
 * entry. The normal asymmetric verifier and uncached live-session dependency
 * are used; the final SQL transaction also checks current authority. */
export async function verifyFinalRestoreIdentity(ctx:DbContext,waitUntil:(promise:Promise<unknown>)=>void) {
  const claims=await ctx.deps.verifyAccessToken(ctx.accessToken,ctx.env,waitUntil);
  if(claims.sub!==ctx.actorId||claims.sessionId!==ctx.sessionId)
    throw new ApiError('unauthorized');
  if(!Number.isFinite(claims.exp)||claims.exp<=Date.now()/1000)throw new ApiError('token_expired');
  if(!await ctx.deps.liveSession.isLive({
    actorId:claims.sub,sessionId:claims.sessionId,requestId:ctx.requestId,env:ctx.env,deps:ctx.deps,
  }))throw new ApiError('session_revoked');
  if(claims.exp<=Date.now()/1000)throw new ApiError('token_expired');
}

type PreparedRestore=Awaited<ReturnType<typeof prepareReviewRestoreRegistryTransfer>>;

/** Internal review-only prepared-to-commit boundary. A completed receipt is
 * returned without reading R2. Otherwise only an already prepared plan may
 * be passed here, never a client-supplied plan. No PUT, cleanup, or automatic
 * write retry. Frozen database state is independently enforced by the RPC.
 * R2 is not transactionally locked: physical checks are point-in-time only. */
export async function finalizePreparedReviewArchiveRestore(
  ctx:DbContext,job:ReviewRestoreJob,prepared:PreparedRestore,
  deps:{bucket:Pick<R2Bucket,'get'>;waitUntil:(promise:Promise<unknown>)=>void},
) {
  // Snapshot the exact trusted payload before asynchronous operations.
  const claim={...prepared.writeClaim};
  const planText=JSON.stringify(prepared.relations);
  const verifiedObjects=JSON.parse(JSON.stringify(prepared.relations.rows.storage_objects)) as
    typeof prepared.relations.rows.storage_objects;
  if(prepared.receipt.status!=='prepared'||prepared.receipt.jobId!==job.jobId||
    claim.jobId!==job.jobId||prepared.receipt.targetWorkspaceId!==claim.targetWorkspaceId||
    verifiedObjects.length<1||verifiedObjects.length>10||
    new Set(verifiedObjects.map(row=>row.object_key)).size!==verifiedObjects.length||
    verifiedObjects.some(row=>row.workspace_id!==claim.targetWorkspaceId||
      row.billing_account_id!==job.targetBillingAccountId))return invalidBackupSource();
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(planText));
  const hash=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
  if(hash!==claim.relationSha256)return invalidBackupSource();

  await verifyFinalRestoreIdentity(ctx,deps.waitUntil);
  const existing=await readReviewArchiveRestoreReceipt(ctx,job);
  if(existing){
    if(existing.workspaceId!==claim.targetWorkspaceId)return invalidBackupSource();
    return existing;
  }
  // Fresh read of every physical object AFTER preparation froze writes.
  // Verify length, digest and job/token ownership from the same GET body.
  for(const row of verifiedObjects)
    await verifyReviewStagedRestoreObject(deps.bucket,row,job.jobId,claim.writeToken);
  // Recheck identity again after potentially expensive object reads.
  await verifyFinalRestoreIdentity(ctx,deps.waitUntil);
  return executeReviewArchiveRestore(ctx,job,{...claim,planText,verifiedObjects});
}
