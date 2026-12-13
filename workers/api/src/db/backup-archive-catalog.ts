import { z } from 'zod';
import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { ApiError } from '../errors.ts';
import type { DbContext } from './context.ts';
import { privilegedDb } from './privileged.ts';

const Seal = z.strictObject({
  evidence: z.unknown(),
  creatorId: Uuid,
  billingAccountId: Uuid,
  kind: z.enum(['automatic', 'pre_restore', 'manual']),
  retainUntil: z.iso.datetime({ offset: true }),
  objectKey: z.string(),
  storageRequestId: Uuid,
  storedBytes: z.int().positive().max(25_000_000),
  storedSha256: z.string().regex(/^[0-9a-f]{64}$/),
  encryptionFormat: z.literal('CTBE0001'),
  keyVersion: z.int().positive().max(2_147_483_647),
});

export type ReviewBackupArchiveSeal = z.infer<typeof Seal>;

/** Internal evidence read, scoped to the verified JWT context and server environment. */
export async function readReviewBackupArchiveSeal(ctx: DbContext, query: {
  environmentId: string; backupId: string; sourceWorkspaceId: string;
}): Promise<ReviewBackupArchiveSeal | null> {
  const result = await privilegedDb(ctx).rpc<unknown>('review_read_backup_archive_seal', {
    p_actor_id: ctx.actorId,
    p_session_id: ctx.sessionId,
    p_workspace_id: query.sourceWorkspaceId,
    p_backup_id: query.backupId,
    p_environment_id: query.environmentId,
  }, { schema: 'api', readOnly: true });
  if (result && typeof result === 'object' && 'status' in result && result.status === 'denied') return null;
  const parsed = Seal.safeParse(result);
  if (!parsed.success || parsed.data.creatorId !== ctx.actorId ||
      parsed.data.objectKey !== `workspaces/${query.sourceWorkspaceId}/backups/${parsed.data.storageRequestId}`) {
    throw new ApiError('upstream_unavailable');
  }
  return parsed.data;
}
