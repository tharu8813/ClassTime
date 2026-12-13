import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { readReviewArchiveRestoreReceipt, runReviewEmptyArchiveRestore, type ReviewRestoreJob } from '../db/backup-restore-transaction.ts';
import { reserveReviewArchiveRestore } from '../db/backup-restore-reservations.ts';
import { rebuildPreparedReviewRestore, reserveReviewRestoreObjects } from './backup-restore-reservations.ts';
import { stageReviewRestoreObjects } from './backup-restore-object-staging.ts';
import { finalizePreparedReviewArchiveRestore, prepareReviewRestoreRegistryTransfer, verifyFinalRestoreIdentity } from './backup-restore-registry-transfer.ts';
import type { DbContext } from '../db/context.ts';
import type { ReviewBackupKeyring } from './backup-archive-encryption.ts';
import { prepareCatalogReviewArchiveRestorePreflight } from './backup-catalog-restore-preflight.ts';
import { invalidBackupSource } from './backup-draft-source.ts';

type Request = Omit<ReviewRestoreJob, 'environmentId'>;

/** Review-only execution for the zero-object case. Refuse every archive with
 * child rows until their reservation and historical replay are transactional. */
export async function restoreReviewEmptyArchive(
  ctx: DbContext, request: Request,
  deps: { keyring: ReviewBackupKeyring; bucket: Pick<R2Bucket, 'get' | 'head'> },
) {
  const job = { ...request, environmentId: deps.keyring.environmentId };
  if (Object.values(job).some(id => !Uuid.safeParse(id).success || id !== id.toLowerCase())) return invalidBackupSource();
  const existing = await runReviewEmptyArchiveRestore(ctx, job);
  if (existing) return { workspaceId: existing, canRestore: false as const };
  const review = await prepareCatalogReviewArchiveRestorePreflight(ctx, request, deps);
  const rows = review.relations?.rows;
  const workspace = rows?.workspaces[0];
  if (!rows || !workspace || rows.workspaces.length !== 1 || review.storageQuota.requiredBytes !== '0' ||
    Object.entries(rows).some(([table, entries]) => table !== 'workspaces' && entries.length !== 0)) {
    return invalidBackupSource();
  }
  const workspaceId = await runReviewEmptyArchiveRestore(ctx, job, {
    archiveSha256: review.provenance.archiveSha256, workspace,
  });
  if (!workspaceId) return invalidBackupSource();
  return { workspaceId, canRestore: false as const };
}

/** Review-only orchestration for historical archives with stored objects.
 * A completed receipt needs neither the original archive nor a reconstructed
 * plan. An unclaimed reservation may be resumed after a lost reservation
 * reply; an existing write claim is deliberately NOT resumed here because
 * staging/preparation may have an ambiguous outcome. No automatic retry,
 * compensation, release, job replacement, HTTP exposure or scheduler.
 * The underlying database gates remain authoritative under concurrent calls.
 */
export async function restoreReviewHistoricalArchive(
  ctx:DbContext,request:Request,
  deps:{keyring:ReviewBackupKeyring;bucket:Pick<R2Bucket,'get'|'head'|'put'>;
    waitUntil:(promise:Promise<unknown>)=>void},
) {
  const scope:Request={
    jobId:request.jobId,backupId:request.backupId,
    sourceWorkspaceId:request.sourceWorkspaceId,targetBillingAccountId:request.targetBillingAccountId,
  };
  const job={...scope,environmentId:deps.keyring.environmentId};
  if(Object.values(job).some(id=>!Uuid.safeParse(id).success||id!==id.toLowerCase()))return invalidBackupSource();
  await verifyFinalRestoreIdentity(ctx,deps.waitUntil);
  const existing=await readReviewArchiveRestoreReceipt(ctx,job);
  if(existing)return existing;

  // Missing receipt alone does not authorize a repeat write. Inspect the
  // scoped durable hold: released/frozen/expired holds fail closed in SQL.
  // A previously claimed hold requires separate restart/drain recovery.
  const prior=await reserveReviewArchiveRestore(ctx,job);
  if(prior?.writeToken)return invalidBackupSource();
  const reservation=await reserveReviewRestoreObjects(ctx,scope,deps);
  if(prior&&reservation.targetWorkspaceId!==prior.targetWorkspaceId)return invalidBackupSource();
  await verifyFinalRestoreIdentity(ctx,deps.waitUntil);
  const staged=await stageReviewRestoreObjects(ctx,scope,deps);
  if(staged.targetWorkspaceId!==reservation.targetWorkspaceId)return invalidBackupSource();
  const prepared=await prepareReviewRestoreRegistryTransfer(ctx,scope,deps);
  if(prepared.receipt.targetWorkspaceId!==reservation.targetWorkspaceId||
    prepared.relations.rows.storage_objects.length!==staged.stagedObjectCount)return invalidBackupSource();
  return finalizePreparedReviewArchiveRestore(ctx,job,prepared,deps);
}

/** Explicit prepared-only restart. Reconstruct the exact plan from the
 * still-retained sealed archive and frozen allocation. No new reservation,
 * claim, PUT, prepare transition, capacity release or automatic write retry.
 * Uncertain/unsettled staging remains quarantined; completed work uses the
 * existing receipt before touching either source or target storage. */
export async function resumePreparedReviewHistoricalArchive(
  ctx:DbContext,request:Request,
  deps:{keyring:ReviewBackupKeyring;bucket:Pick<R2Bucket,'get'|'head'>;
    waitUntil:(promise:Promise<unknown>)=>void},
) {
  const scope:Request={
    jobId:request.jobId,backupId:request.backupId,
    sourceWorkspaceId:request.sourceWorkspaceId,targetBillingAccountId:request.targetBillingAccountId,
  };
  const job={...scope,environmentId:deps.keyring.environmentId};
  if(Object.values(job).some(id=>!Uuid.safeParse(id).success||id!==id.toLowerCase()))return invalidBackupSource();
  await verifyFinalRestoreIdentity(ctx,deps.waitUntil);
  const existing=await readReviewArchiveRestoreReceipt(ctx,job);
  if(existing)return existing;
  const prepared=await rebuildPreparedReviewRestore(ctx,scope,deps);
  return finalizePreparedReviewArchiveRestore(ctx,job,prepared,deps);
}
