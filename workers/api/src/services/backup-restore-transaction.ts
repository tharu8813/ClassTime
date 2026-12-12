import { Uuid } from '../../../../packages/api-contract/src/index.ts';
import { runReviewEmptyArchiveRestore, type ReviewRestoreJob } from '../db/backup-restore-transaction.ts';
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
