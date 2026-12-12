import { readReviewBackupArchiveSeal, type ReviewBackupArchiveSeal } from '../db/backup-archive-catalog.ts';
import type { DbContext } from '../db/context.ts';
import { readReviewRestoreTargetEvidence } from '../db/workspaces.ts';
import { prepareReviewArchiveRestorePreflight } from './backup-archive-restore-preflight.ts';

type Request = {
  backupId: string;
  sourceWorkspaceId: string;
  targetBillingAccountId: string;
};

/** Server-only composition. The byte reader receives the DB-selected object and
 * must verify and decrypt it before returning a bounded CTBK0001 archive. */
export async function prepareCatalogReviewArchiveRestorePreflight(
  ctx: DbContext,
  request: Request,
  deps: {
    environmentId: string;
    readArchive: (seal: ReviewBackupArchiveSeal, archiveBytes: number) => Promise<Uint8Array | null>;
    targetBucket: Pick<R2Bucket, 'head'>;
  },
  allocate?: () => string,
) {
  let seal: ReviewBackupArchiveSeal | null = null;
  return prepareReviewArchiveRestorePreflight({
    ...request, actorId: ctx.actorId, sessionId: ctx.sessionId,
  }, {
    environmentId: deps.environmentId,
    async readSealedArchive(query) {
      seal = await readReviewBackupArchiveSeal(ctx, query);
      return seal?.evidence;
    },
    readArchiveBytes: async ({ byteLength }) => seal ? deps.readArchive(seal, byteLength) : null,
    readCurrentTarget: query => readReviewRestoreTargetEvidence(ctx, query),
    targetBucket: deps.targetBucket,
  }, allocate);
}
