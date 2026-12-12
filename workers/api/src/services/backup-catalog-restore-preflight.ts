import { readReviewBackupArchiveSeal, type ReviewBackupArchiveSeal } from '../db/backup-archive-catalog.ts';
import type { DbContext } from '../db/context.ts';
import { readReviewRestoreTargetEvidence } from '../db/workspaces.ts';
import { decryptReviewBackupArchive, reviewEncryptedBackupSize, type ReviewBackupKeyring } from './backup-archive-encryption.ts';
import { prepareReviewArchiveRestorePreflight } from './backup-archive-restore-preflight.ts';
import { invalidBackupSource, verifyR2ObjectBytes } from './backup-draft-source.ts';

type Request = {
  backupId: string;
  sourceWorkspaceId: string;
  targetBillingAccountId: string;
};

/** Server-only composition. Read exactly the DB-selected encrypted object
 * and verify its full hash before handing plaintext to archive validation. */
export async function prepareCatalogReviewArchiveRestorePreflight(
  ctx: DbContext,
  request: Request,
  deps: {
    keyring: ReviewBackupKeyring;
    bucket: Pick<R2Bucket, 'get' | 'head'>;
    includeTargetBytes?: true;
    /** Internal staging replay only; never accept a verifier from clients. */
    verifyExistingTarget?: (key:string, existing:R2Object)=>Promise<void>;
  },
  allocate?: () => string,
) {
  let seal: ReviewBackupArchiveSeal | null = null;
  return prepareReviewArchiveRestorePreflight({
    backupId: request.backupId, sourceWorkspaceId: request.sourceWorkspaceId,
    targetBillingAccountId: request.targetBillingAccountId, actorId: ctx.actorId, sessionId: ctx.sessionId,
  }, {
    environmentId: deps.keyring.environmentId,
    async readSealedArchive(query) {
      seal = await readReviewBackupArchiveSeal(ctx, query);
      return seal?.evidence;
    },
    async readArchiveBytes({ byteLength, sourceWorkspaceId, backupId }) {
      if (!seal || seal.storedBytes !== reviewEncryptedBackupSize(byteLength)) return invalidBackupSource();
      const ciphertext = await verifyR2ObjectBytes(deps.bucket, {
        key: seal.objectKey, sizeBytes: seal.storedBytes, sha256: seal.storedSha256,
      });
      return decryptReviewBackupArchive(ciphertext, {
        backupId, sourceWorkspaceId, ownerId: ctx.actorId, billingAccountId: seal.billingAccountId,
      }, deps.keyring, seal.keyVersion);
    },
    readCurrentTarget: query => readReviewRestoreTargetEvidence(ctx, query),
    targetBucket: deps.bucket,
    includeRelations: true,
    ...(deps.includeTargetBytes ? { includeTargetBytes: true as const } : {}),
    ...(deps.verifyExistingTarget ? { verifyExistingTarget: deps.verifyExistingTarget } : {}),
  }, allocate);
}
