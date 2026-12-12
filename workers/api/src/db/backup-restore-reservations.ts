import { z } from 'zod';
import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { ApiError } from '../errors.ts';
import type { ReviewRestoreJob } from './backup-restore-transaction.ts';
import type { DbContext, SystemDbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';

const Id = Uuid.refine(value => value === value.toLowerCase());
const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const HeldObject = z.strictObject({
  object_key: z.string().min(1).max(1024),
  request_id: Id,
  purpose: z.enum(['workspace_file','private_material','test','library','workspace_version',
    'publication_student','publication_private','student_draft','submission','grading']),
  billing_account_id: Id, workspace_id: Id,
  size_bytes: z.string().regex(/^(0|[1-9][0-9]{0,7})$/).refine(value => Number(value) <= 10_000_000),
  sha256: Hash,
});
const Held = z.strictObject({
  status: z.literal('held'),
  targetWorkspaceId: Id,
  reservedBytes: z.string().regex(/^(0|[1-9][0-9]{0,8})$/),
  targetIds: z.array(Id).min(1).max(20000),
  accountIds: z.array(Id).min(1).max(10001),
  archiveSha256: Hash,
  relationSha256: Hash,
  objects: z.array(HeldObject).min(1).max(10),
  writeToken: Id.nullable(),
});
export type ReviewHeldRestorePlan = z.infer<typeof Held>;
export type ReviewRestoreReservationPlan = {
  workspaceId: string;
  archiveSha256: string;
  relationSha256: string;
  targetIds: string[];
  accountIds: string[];
  objects: Array<{ object_key: string; request_id: string; sha256: string; size_bytes: string; purpose: string }>;
};

export async function reserveReviewArchiveRestore(ctx: DbContext, job: ReviewRestoreJob, plan?: ReviewRestoreReservationPlan) {
  const raw = await privilegedDb(ctx).rpc<unknown>('review_reserve_archive_restore', {
    p_actor_id: ctx.actorId,
    p_session_id: ctx.sessionId,
    p_environment_id: job.environmentId,
    p_job_id: job.jobId,
    p_backup_id: job.backupId,
    p_source_workspace_id: job.sourceWorkspaceId,
    p_billing_account_id: job.targetBillingAccountId,
    p_plan: plan ?? null,
  }, { schema: 'api', readOnly: plan === undefined });
  return parseHeldRestore(ctx,job,raw,plan===undefined);
}

function parseHeldRestore(ctx:DbContext,job:ReviewRestoreJob,raw:unknown,allowMissing:boolean) {
  const held = Held.safeParse(raw);
  if (held.success) {
    const h = held.data;
    const ids = new Set(h.targetIds), accounts = new Set(h.accountIds);
    if (h.targetWorkspaceId === job.sourceWorkspaceId || h.targetWorkspaceId !== h.targetIds[0] ||
        ids.size !== h.targetIds.length || accounts.size !== h.accountIds.length ||
        !accounts.has(ctx.actorId) || h.targetIds.some(id => accounts.has(id) || id === job.jobId ||
          id === job.backupId || id === job.targetBillingAccountId || id === ctx.sessionId) ||
        new Set(h.objects.map(o => o.object_key)).size !== h.objects.length ||
        new Set(h.objects.map(o => o.request_id)).size !== h.objects.length ||
        h.objects.some(o => o.workspace_id !== h.targetWorkspaceId ||
          o.billing_account_id !== job.targetBillingAccountId || !ids.has(o.request_id)) ||
        h.objects.reduce((sum, o) => sum + BigInt(o.size_bytes), 0n).toString() !== h.reservedBytes) {
      throw new ApiError('state_conflict');
    }
    return h;
  }
  const status = raw && typeof raw === 'object' && 'status' in raw ? raw.status : undefined;
  if (status === 'missing' && allowMissing) return null;
  if (status === 'denied') throw new ApiError('not_found');
  if (status === 'quota') throw new ApiError('quota_exceeded');
  if (status === 'invalid' || status === 'conflict') throw new ApiError('state_conflict');
  throw new ApiError('upstream_unavailable');
}

/** Read-only evidence for explicit prepared-job restart. No new write claim. */
export async function readPreparedReviewArchiveRestore(ctx:DbContext,job:ReviewRestoreJob) {
  if(Object.values(job).some(id=>!Id.safeParse(id).success))throw new ApiError('state_conflict');
  const raw=await privilegedDb(ctx).rpc<unknown>('review_read_prepared_archive_restore',{
    p_actor_id:ctx.actorId,p_session_id:ctx.sessionId,
    p_environment_id:job.environmentId,p_job_id:job.jobId,p_backup_id:job.backupId,
    p_source_workspace_id:job.sourceWorkspaceId,p_billing_account_id:job.targetBillingAccountId,
  },{schema:'api',readOnly:true});
  const held=parseHeldRestore(ctx,job,raw,false);
  if(!held||held.writeToken===null)throw new ApiError('state_conflict');
  return {...held,writeToken:held.writeToken};
}

const WriteClaim = z.strictObject({
  status: z.literal('claimed'),
  jobId: Id,
  targetWorkspaceId: Id,
  writeToken: Id,
  relationSha256: Hash,
  archiveSha256: Hash,
});

/** Internal only. Recheck durable write intent before each isolated staging operation.
 * Not a distributed lock or a production write lease. */
export async function claimReviewArchiveRestoreWrite(ctx: DbContext, job: ReviewRestoreJob,
  evidence: Pick<ReviewHeldRestorePlan, 'targetWorkspaceId' | 'relationSha256' | 'archiveSha256'>) {
  const raw = await privilegedDb(ctx).rpc<unknown>('review_claim_archive_restore_write', {
    p_actor_id: ctx.actorId,
    p_session_id: ctx.sessionId,
    p_environment_id: job.environmentId,
    p_job_id: job.jobId,
    p_backup_id: job.backupId,
    p_source_workspace_id: job.sourceWorkspaceId,
    p_billing_account_id: job.targetBillingAccountId,
    p_relation_sha256: evidence.relationSha256,
    p_archive_sha256: evidence.archiveSha256,
  }, { schema: 'api', readOnly: false });
  const claim = WriteClaim.safeParse(raw);
  if (claim.success) {
    if (claim.data.jobId !== job.jobId || claim.data.targetWorkspaceId !== evidence.targetWorkspaceId ||
        claim.data.relationSha256 !== evidence.relationSha256 ||
        claim.data.archiveSha256 !== evidence.archiveSha256) throw new ApiError('state_conflict');
    return claim.data;
  }
  const status = raw && typeof raw === 'object' && 'status' in raw ? raw.status : undefined;
  if (status === 'denied') throw new ApiError('not_found');
  if (status === 'quota') throw new ApiError('quota_exceeded');
  if (status === 'conflict' || status === 'invalid') throw new ApiError('state_conflict');
  throw new ApiError('upstream_unavailable');
}

const PutAttempt = (status: 'begun' | 'settled') => z.strictObject({
  status: z.literal(status), attemptId: Id,
});
type PutClaim = z.infer<typeof WriteClaim>;
type PutOutcome = 'created' | 'condition_failed';

function verifyPutReply(raw: unknown, status: 'begun' | 'settled', attemptId: string) {
  const reply = PutAttempt(status).safeParse(raw);
  if (reply.success && reply.data.attemptId === attemptId) return;
  const code = raw && typeof raw === 'object' && 'status' in raw ? raw.status : undefined;
  if (code === 'denied') throw new ApiError('not_found');
  if (code === 'quota') throw new ApiError('quota_exceeded');
  if (code === 'conflict' || code === 'invalid') throw new ApiError('state_conflict');
  throw new ApiError('upstream_unavailable');
}

/** A fresh, single-use permit for one physical PUT. A lost begin reply must
 * never be interpreted as permission to execute or reissue that attempt. */
export async function beginReviewArchiveRestorePut(ctx: DbContext, job: ReviewRestoreJob,
  claim: PutClaim, attemptId: string, objectKey: string) {
  if (claim.jobId !== job.jobId || !Id.safeParse(attemptId).success) throw new ApiError('state_conflict');
  const raw = await privilegedDb(ctx).rpc<unknown>('review_begin_archive_restore_put', {
    p_actor_id: ctx.actorId,
    p_session_id: ctx.sessionId,
    p_environment_id: job.environmentId,
    p_job_id: job.jobId,
    p_backup_id: job.backupId,
    p_source_workspace_id: job.sourceWorkspaceId,
    p_billing_account_id: job.targetBillingAccountId,
    p_relation_sha256: claim.relationSha256,
    p_archive_sha256: claim.archiveSha256,
    p_write_token: claim.writeToken,
    p_attempt_id: attemptId,
    p_object_key: objectKey,
  }, { schema: 'api', readOnly: false });
  verifyPutReply(raw, 'begun', attemptId);
}

/** Only a definitive return from this invocation's own R2 PUT permits
 * acknowledgement. Never call from a catch/finally or a later GET/HEAD. */
export async function settleReviewArchiveRestorePut(ctx: DbContext, job: ReviewRestoreJob,
  claim: PutClaim, attemptId: string, outcome: PutOutcome) {
  if (claim.jobId !== job.jobId) throw new ApiError('state_conflict');
  const raw = await privilegedDb(ctx).rpc<unknown>('review_settle_archive_restore_put', {
    p_actor_id: ctx.actorId,
    p_session_id: ctx.sessionId,
    p_environment_id: job.environmentId,
    p_job_id: job.jobId,
    p_write_token: claim.writeToken,
    p_attempt_id: attemptId,
    p_outcome: outcome,
  }, { schema: 'api', readOnly: false });
  verifyPutReply(raw, 'settled', attemptId);
}

const Drain = z.union([
  z.strictObject({status: z.literal('ineligible')}),
  z.strictObject({status: z.literal('drained'), pendingAttemptCount: z.literal(0)}),
  z.strictObject({status: z.literal('blocked'), pendingAttemptCount: z.int().min(1).max(100)}),
]);

/** Internal maintenance inspection only. No deletion or capacity release. */
export async function freezeReviewArchiveRestoreWrites(ctx: SystemDbContext, scope: {
  environmentId: string; jobId: string;
}) {
  if (!Id.safeParse(scope.environmentId).success || !Id.safeParse(scope.jobId).success)
    throw new ApiError('state_conflict');
  const raw = await privilegedDb(ctx).rpc<unknown>('review_freeze_archive_restore_writes', {
    p_environment_id: scope.environmentId, p_job_id: scope.jobId,
  }, {schema:'api', readOnly:false});
  const reply = Drain.safeParse(raw);
  if (!reply.success) throw new ApiError('upstream_unavailable');
  return reply.data;
}

const CleanupClaim = z.strictObject({
  status:z.literal('claimed'),jobId:Id,writeToken:Id,cleanupToken:Id,targetWorkspaceId:Id,
  objects:z.array(HeldObject).min(1).max(10),
});
const CleanupStatus = z.strictObject({
  status:z.enum(['ineligible','complete','blocked_writes','blocked_cleanup','blocked_collision']),
});
type CleanupScope = {environmentId:string;jobId:string};

export async function claimReviewArchiveRestoreCleanup(ctx:SystemDbContext,scope:CleanupScope) {
  if(!Id.safeParse(scope.environmentId).success||!Id.safeParse(scope.jobId).success)
    throw new ApiError('state_conflict');
  const raw=await privilegedDb(ctx).rpc<unknown>('review_claim_archive_restore_cleanup',{
    p_environment_id:scope.environmentId,p_job_id:scope.jobId,
  },{schema:'api',readOnly:false});
  const status=CleanupStatus.safeParse(raw);
  if(status.success)return status.data;
  const claim=CleanupClaim.safeParse(raw);
  if(!claim.success)throw new ApiError('upstream_unavailable');
  const c=claim.data;
  if(c.jobId!==scope.jobId || new Set(c.objects.map(o=>o.object_key)).size!==c.objects.length ||
    new Set(c.objects.map(o=>o.request_id)).size!==c.objects.length ||
    new Set(c.objects.map(o=>o.billing_account_id)).size!==1 ||
    c.objects.some(o=>o.workspace_id!==c.targetWorkspaceId || !o.object_key.endsWith('/'+o.request_id)))
    throw new ApiError('state_conflict');
  return c;
}

/** The caller may finish only after its own definitive deletes and a full
 * absence check. Replaying a completed receipt never authorizes a delete. */
export async function finishReviewArchiveRestoreCleanup(ctx:SystemDbContext,scope:CleanupScope,
  cleanupToken:string,absentKeys:string[]) {
  const raw=await privilegedDb(ctx).rpc<unknown>('review_finish_archive_restore_cleanup',{
    p_environment_id:scope.environmentId,p_job_id:scope.jobId,p_cleanup_token:cleanupToken,p_absent_keys:absentKeys,
  },{schema:'api',readOnly:false});
  if(z.strictObject({status:z.literal('complete')}).safeParse(raw).success)return;
  if(raw&&typeof raw==='object'&&'status' in raw&&raw.status==='conflict')throw new ApiError('state_conflict');
  throw new ApiError('upstream_unavailable');
}

const PreparedCommit = z.strictObject({status:z.literal('prepared'),jobId:Id,targetWorkspaceId:Id});

/** Freeze a fully verified live hold. This is not a commit receipt, and
 * does not authorize clients or standalone registry transfer. */
export async function prepareReviewArchiveRestoreCommit(ctx:DbContext,job:ReviewRestoreJob,
  claim:PutClaim,verifiedObjects:ReviewRestoreReservationPlan['objects']) {
  if(claim.jobId!==job.jobId)throw new ApiError('state_conflict');
  const raw=await privilegedDb(ctx).rpc<unknown>('review_prepare_archive_restore_commit',{
    p_actor_id:ctx.actorId,p_session_id:ctx.sessionId,p_environment_id:job.environmentId,
    p_job_id:job.jobId,p_backup_id:job.backupId,p_source_workspace_id:job.sourceWorkspaceId,
    p_billing_account_id:job.targetBillingAccountId,p_relation_sha256:claim.relationSha256,
    p_archive_sha256:claim.archiveSha256,p_write_token:claim.writeToken,p_verified_objects:verifiedObjects,
  },{schema:'api',readOnly:false});
  const parsed=PreparedCommit.safeParse(raw);
  if(parsed.success){
    if(parsed.data.jobId!==job.jobId||parsed.data.targetWorkspaceId!==claim.targetWorkspaceId)
      throw new ApiError('state_conflict');
    return parsed.data;
  }
  const status=raw&&typeof raw==='object'&&'status' in raw?raw.status:undefined;
  if(status==='denied')throw new ApiError('not_found');
  if(status==='quota')throw new ApiError('quota_exceeded');
  if(status==='conflict'||status==='invalid')throw new ApiError('state_conflict');
  throw new ApiError('upstream_unavailable');
}
