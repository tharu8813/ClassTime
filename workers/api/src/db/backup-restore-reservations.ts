import { z } from 'zod';
import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { ApiError } from '../errors.ts';
import type { ReviewRestoreJob } from './backup-restore-transaction.ts';
import type { DbContext } from './context.ts';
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
  if (status === 'missing' && !plan) return null;
  if (status === 'denied') throw new ApiError('not_found');
  if (status === 'quota') throw new ApiError('quota_exceeded');
  if (status === 'invalid' || status === 'conflict') throw new ApiError('state_conflict');
  throw new ApiError('upstream_unavailable');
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
