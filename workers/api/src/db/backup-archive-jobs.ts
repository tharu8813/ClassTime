import { z } from 'zod';
import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { ApiError } from '../errors.ts';
import { buildStorageObjectKey } from '../storage/keys.ts';
import type { DbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';

const Hash = z.string().regex(/^[a-f0-9]{64}$/);
const Evidence = z.strictObject({
  archiveBytes: z.int().positive().max(24_000_100),
  storedBytes: z.int().positive().max(24_000_140),
  keyVersion: z.int().positive().max(2_147_483_647),
  draftRevision: z.string().regex(/^[1-9][0-9]{0,18}$/),
  createdAt: z.iso.datetime({ precision: 3 }),
  metadataSha256: Hash,
  archiveSha256: Hash,
  storedSha256: Hash,
});
const Job = z.strictObject({
  status: z.literal('ok'),
  state: z.enum(['reserved', 'sealed']),
  billingAccountId: Uuid,
  requestId: Uuid,
  writeToken: Uuid,
  objectKey: z.string(),
  evidence: Evidence,
});
const Missing = z.strictObject({ status: z.literal('missing'), billingAccountId: Uuid });
export type ReviewBackupJobEvidence = z.infer<typeof Evidence>;
export type ReviewBackupJobScope = { workspaceId: string; environmentId: string; jobId: string };
type Operation = { action: 'read' } | { action: 'reserve' | 'seal'; evidence: ReviewBackupJobEvidence };

/** Never accepts actor/session from the job request. Disagreement with the
 * registry fails closed before any physical storage operation. */
export async function runReviewBackupArchiveJob(ctx: DbContext, scope: ReviewBackupJobScope, op: Operation) {
  const result = await privilegedDb(ctx).rpc<unknown>('review_backup_archive_job', {
    p_actor_id: ctx.actorId,
    p_session_id: ctx.sessionId,
    p_workspace_id: scope.workspaceId,
    p_environment_id: scope.environmentId,
    p_job_id: scope.jobId,
    p_action: op.action,
    p_evidence: op.action === 'read' ? null : op.evidence,
  }, { schema: 'api', readOnly: op.action === 'read' });
  const missing = Missing.safeParse(result);
  if (missing.success && op.action === 'read') return missing.data;
  const job = Job.safeParse(result);
  if (job.success && job.data.objectKey === buildStorageObjectKey({
    purpose: 'backup', workspaceId: scope.workspaceId, objectUuid: job.data.requestId,
  })) return job.data;

  const status = result && typeof result === 'object' && 'status' in result ? result.status : undefined;
  if (status === 'denied') throw new ApiError('not_found');
  if (status === 'quota') throw new ApiError('quota_exceeded');
  if (status === 'conflict' || status === 'invalid') throw new ApiError('state_conflict');
  throw new ApiError('upstream_unavailable');
}
